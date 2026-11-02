// A full-screen celebration when a ring goes into the cart: gold confetti
// bursts from the button and from both lower corners, and a message pops up in
// the middle of the screen. Decorative only: skipped for reduced motion, and
// the promise resolves after `wait` ms so the next step is never held up long.

const COLORS = ['#f1dcab', '#e2c07c', '#d4a956', '#9c7633', '#fffaf0', '#ffffff'];

type Bit = { x: number; y: number; vx: number; vy: number; r: number; spin: number; size: number; color: string; shape: 0 | 1 | 2; life: number };

function confetti(canvas: HTMLCanvasElement, from: DOMRect) {
  const ctx = canvas.getContext('2d')!;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const W = innerWidth;
  const H = innerHeight;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.scale(dpr, dpr);
  const bits: Bit[] = [];
  const burst = (x: number, y: number, n: number, angle: number, spread: number, speed: number) => {
    for (let i = 0; i < n; i++) {
      const a = angle + (Math.random() - 0.5) * spread;
      const v = speed * (0.55 + Math.random() * 0.6);
      bits.push({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        r: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.3,
        size: 6 + Math.random() * 8,
        color: COLORS[(Math.random() * COLORS.length) | 0]!,
        shape: (Math.random() * 3) as 0 | 1 | 2,
        life: 0,
      });
    }
  };
  const scale = Math.min(1.4, Math.max(0.8, W / 1000));
  // From the button, straight up and out.
  burst(from.left + from.width / 2, from.top + from.height / 2, 70, -Math.PI / 2, Math.PI * 1.3, 15 * scale);
  // Two cannons from the lower corners towards the middle.
  burst(0, H, 90, -Math.PI / 3, 0.7, 24 * scale);
  burst(W, H, 90, (-2 * Math.PI) / 3, 0.7, 24 * scale);
  // A second, later wave keeps it going.
  setTimeout(() => {
    burst(W * 0.15, H, 50, -Math.PI / 2.6, 0.6, 21 * scale);
    burst(W * 0.85, H, 50, -Math.PI / 1.6, 0.6, 21 * scale);
  }, 280);

  const start = performance.now();
  const frame = (now: number) => {
    const t = now - start;
    ctx.clearRect(0, 0, W, H);
    for (const b of bits) {
      b.life++;
      b.vx *= 0.985;
      b.vy = b.vy * 0.985 + 0.38;
      b.x += b.vx;
      b.y += b.vy;
      b.r += b.spin;
      const fade = t > 1900 ? Math.max(0, 1 - (t - 1900) / 700) : 1;
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.translate(b.x, b.y);
      ctx.rotate(b.r);
      ctx.fillStyle = b.color;
      ctx.shadowColor = 'rgba(226, 192, 124, 0.8)';
      ctx.shadowBlur = 8;
      if (b.shape === 0) ctx.fillRect(-b.size / 2, -b.size / 4, b.size, b.size / 2);
      else if (b.shape === 1) {
        ctx.beginPath();
        ctx.arc(0, 0, b.size / 3, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // A small four-point sparkle.
        const s = b.size / 1.6;
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.lineTo(s * 0.25, -s * 0.25);
        ctx.lineTo(s, 0);
        ctx.lineTo(s * 0.25, s * 0.25);
        ctx.lineTo(0, s);
        ctx.lineTo(-s * 0.25, s * 0.25);
        ctx.lineTo(-s, 0);
        ctx.lineTo(-s * 0.25, -s * 0.25);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
    if (t < 2600) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** Plays the celebration; resolves after `wait` ms. */
export function celebrate(from: Element, message = 'দারুণ পছন্দ!', wait = 1100): Promise<void> {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('animate' in document.body)) return Promise.resolve();
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000;display:grid;place-items:center';
  const glow = document.createElement('div');
  glow.style.cssText =
    'position:absolute;inset:0;background:radial-gradient(circle at 50% 50%, rgba(226,192,124,0.28), rgba(10,10,11,0.55) 60%, rgba(10,10,11,0.7))';
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  const card = document.createElement('div');
  card.style.cssText =
    'position:relative;display:grid;justify-items:center;gap:8px;padding:28px 40px;border-radius:24px;background:linear-gradient(135deg,#f1dcab,#d4a956 55%,#f1dcab);color:#0a0a0b;box-shadow:0 30px 90px rgba(0,0,0,0.6),0 0 0 1px rgba(255,255,255,0.4) inset;text-align:center;font-family:inherit';
  const icon = document.createElement('div');
  icon.textContent = '🎉';
  icon.style.cssText = 'font-size:56px;line-height:1';
  const title = document.createElement('div');
  title.textContent = message;
  title.lang = 'bn';
  title.style.cssText = 'font-size:clamp(26px,5vw,40px);font-weight:700;line-height:1.2';
  const sub = document.createElement('div');
  sub.textContent = 'রিংটা আপনার কার্টে যোগ হয়েছে';
  sub.lang = 'bn';
  sub.style.cssText = 'font-size:16px;font-weight:600;opacity:0.75';
  card.appendChild(icon);
  card.appendChild(title);
  card.appendChild(sub);
  layer.appendChild(glow);
  layer.appendChild(canvas);
  layer.appendChild(card);
  document.body.appendChild(layer);

  const r = from.getBoundingClientRect();
  confetti(canvas, r);
  from.animate([{ transform: 'scale(1)' }, { transform: 'scale(0.92)' }, { transform: 'scale(1.06)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' });
  glow.animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 2200, easing: 'ease-out', fill: 'forwards' });
  card.animate(
    [
      { transform: 'scale(0.3) rotate(-8deg)', opacity: 0 },
      { transform: 'scale(1.12) rotate(2deg)', opacity: 1, offset: 0.18 },
      { transform: 'scale(1) rotate(0deg)', opacity: 1, offset: 0.3 },
      { transform: 'scale(1) rotate(0deg)', opacity: 1, offset: 0.72 },
      { transform: 'scale(0.9) translateY(-20px)', opacity: 0 },
    ],
    { duration: 2000, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' },
  );
  icon.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(-14deg) scale(1.15)' }, { transform: 'rotate(10deg)' }, { transform: 'rotate(0)' }], {
    duration: 700,
    delay: 250,
    easing: 'ease-in-out',
  });
  setTimeout(() => layer.remove(), 2700);
  return new Promise((resolve) => setTimeout(resolve, wait));
}
