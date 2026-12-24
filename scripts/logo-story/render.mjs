// Renders the logo story films and stills into public/hero.
// Needs ffmpeg, a Chromium for Playwright, and two packages that the shop
// itself does not use:
//   npm install --no-save three@0.160.0 playwright
//   node scripts/logo-story/render.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(root, 'public/hero');
const FPS = 60;
const SECONDS = 7.6;
// half: half of the visible height in logo units; x, y: shift of the logo.
// films: file name, size, frames per second, quality (lower is better), H.264 level.
const VIEWS = {
  wide: {
    w: 2240, h: 1008, half: 34, x: 0.13, y: -0.015, still: true,
    films: [['wide', '2240:1008', 60, 23, '5.0'], ['wide-lite', '1280:576', 30, 27, '3.1']],
  },
  phone: {
    w: 1200, h: 900, half: 29.5, x: 0, y: -0.03, still: true,
    films: [['phone-v2', '960:720', 30, 25, '3.1'], ['phone-lite', '800:600', 30, 28, '3.1']],
  },
  // The small logo itself, on the header's own dark colour.
  mark: { w: 1008, h: 720, half: 29, x: 0, y: 0, plain: 0.0092, films: [['mark-v2', '336:240', 30, 27, '3.1']] },
};

const PAGE = `<!doctype html><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script>
<canvas id="c"></canvas><script type="module">
import { create } from '/scripts/logo-story/scene.js';
const c = document.getElementById('c');
window.start = (view) => { const m = create(c, view); window.frame = (t) => { m.render(t); return c.toDataURL('image/png'); }; };
window.ready = true;
</script>`;

const server = http
  .createServer((req, res) => {
    if (req.url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
    const file = path.join(root, req.url);
    if (!file.startsWith(root) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(file));
  })
  .listen(0);
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

for (const [name, view] of Object.entries(VIEWS)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logo-story-'));
  const page = await browser.newPage();
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.waitForFunction(() => window.ready);
  await page.evaluate((v) => window.start(v), view);
  const shot = async (t) => Buffer.from((await page.evaluate((s) => window.frame(s), t)).split(',')[1], 'base64');
  const count = Math.round(SECONDS * FPS);
  for (let i = 0; i <= count; i++) fs.writeFileSync(path.join(dir, `${String(i).padStart(4, '0')}.png`), await shot(i / FPS));
  // The still is the first frame, so the film starts without a jump.
  if (view.still) await sharp(await shot(0)).webp({ quality: 86 }).toFile(path.join(out, `logo-story-${name}.webp`));
  for (const [file, size, fps, crf, level] of view.films) {
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, '%04d.png'), '-an',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-tune', 'animation', '-profile:v', 'high', '-level', level, '-refs', '3',
      '-vf', `fps=${fps},scale=${size}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`,
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', '+faststart',
      path.join(out, `logo-story-${file}.mp4`),
    ]);
  }
  fs.rmSync(dir, { recursive: true });
  await page.close();
}
await browser.close();
server.close();
