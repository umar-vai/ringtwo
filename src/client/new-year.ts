// New Year 2027 campaign page: ring finder, ring battle, finger size, scratch
// card, member tray and the ready-made order message. Choices stay in this
// browser; buying goes through the shop's own cart and checkout.
import type { PageRing } from '../server/new-year';
import { bn, HERO_ART, FIRST_ART, DUEL_ART, type RingColor } from '../domain/new-year';
import { cart } from './cart';

type Size = PageRing['sizes'][number];
type Choice = { id: string; v: string };
type Saved = { picks: Choice[]; cardName: string; name: string; district: string };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const data = JSON.parse($('ny-data').textContent!) as { rings: PageRing[]; memberPercent: number; whatsapp: string };
const RINGS = data.rings;
const FREE = 'Free Size';
const TILE: Record<RingColor, string> = { k: '#E4C9A8', r: '#F3E7D3', w: '#7FB7D6', n: '#F28C5B', g: '#2f7d5c' };

const taka = (minor: number) => bn((minor / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })) + ' টাকা';
const sizeName = (s: string) => (s === FREE ? 'ফ্রি সাইজ' : s);
const label = (r: PageRing) => `${r.name} #${r.code}`;
const byArt = (art: string) => RINGS.find((r) => r.art === art);
const lowest = (r: PageRing) => Math.min(...r.sizes.map((s) => s.p));

/** The ring and size behind a saved choice, or null when it is no longer for sale. */
const resolve = (c: Choice): { ring: PageRing; size: Size } | null => {
  const ring = RINGS.find((r) => r.id === c.id);
  const size = ring?.sizes.find((s) => s.v === c.v);
  return ring && size ? { ring, size } : null;
};

const STORE = 'rh-ny27';
let state: Saved = { picks: [], cardName: '', name: '', district: '' };
try {
  state = { ...state, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') };
} catch {
  // Private mode or damaged storage: start empty.
}
state.picks = (Array.isArray(state.picks) ? state.picks : []).filter(resolve);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string | null): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Element.append, typed without the Workers runtime's own Element clashing. */
const put = (parent: Node, ...nodes: (Node | string)[]) => (parent as ParentNode).append(...nodes);

function picture(r: PageRing) {
  const box = el('div', 'im' + (r.photo ? ' ph' : ''));
  box.style.background = r.photo ? '#000' : TILE[r.color];
  const img = el('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.width = img.height = 480;
  img.alt = label(r);
  img.src = r.src;
  put(box, img);
  return box;
}

const cartItem = (ring: PageRing, size: Size) => ({
  variantId: size.v,
  title: ring.title,
  size: size.s,
  slug: ring.slug,
  image: ring.imageKey,
  priceMinor: size.p,
});

// Tells the shop which rings were chosen (no personal details), once per choice.
let lastLogged = '';
function logPick(channel: 'whatsapp' | 'website', variantIds: string[]) {
  const key = channel + variantIds.join();
  if (!variantIds.length || key === lastLogged) return;
  lastLogged = key;
  fetch('/api/campaign/pick', {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, variantIds: variantIds.slice(0, 20) }),
  }).catch(() => {});
}

function add(ring: PageRing, size: Size) {
  state.picks.push({ id: ring.id, v: size.v });
  update();
  const bar = $('bar');
  bar.classList.remove('bump');
  void bar.offsetWidth;
  bar.classList.add('bump');
}

function card(r: PageRing, wanted: string) {
  const c = el('article', 'rc');
  let size = r.sizes.find((s) => s.s === wanted) ?? r.sizes[0]!;
  const price = el('div', 'pr', taka(size.p));
  const title = el('h3');
  const link = el('a', '', label(r));
  link.href = '/product/' + r.slug;
  put(title, link);
  const sizes = el('div', 'sz');
  sizes.setAttribute('role', 'group');
  sizes.setAttribute('aria-label', 'সাইজ');
  for (const s of r.sizes) {
    const b = el('button', '', sizeName(s.s));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(s === size));
    b.onclick = () => {
      size = s;
      price.textContent = taka(s.p);
      for (const other of sizes.children) other.setAttribute('aria-pressed', String(other === b));
    };
    put(sizes, b);
  }
  const actions = el('div', 'ac');
  const pick = el('button', '', 'বাছাই করুন');
  pick.type = 'button';
  pick.onclick = () => {
    add(r, size);
    pick.textContent = 'বাছা হয়েছে';
    setTimeout(() => (pick.textContent = 'আরেকটা নিন'), 1100);
  };
  const buy = el('button', 'buy', 'ওয়েবসাইটে কিনুন');
  buy.type = 'button';
  buy.setAttribute('aria-label', `${label(r)} ওয়েবসাইটে কিনুন`);
  buy.onclick = () => {
    logPick('website', [size.v]);
    cart.buyNow(cartItem(r, size));
  };
  put(actions, pick, buy);
  put(c, picture(r), title, price, sizes, actions);
  return c;
}

/* The zero in 2027 */
const heroRings = HERO_ART.flatMap(([art, bg]) => {
  const ring = byArt(art);
  return ring ? [{ ring, bg }] : [];
});
if (heroRings.length) {
  let h = 0;
  const zero = $('zero');
  const img = zero.querySelector('img')!;
  const preload = () => (new Image().src = heroRings[(h + 1) % heroRings.length]!.ring.src);
  zero.onclick = () => {
    h = (h + 1) % heroRings.length;
    const { ring, bg } = heroRings[h]!;
    img.src = ring.src;
    zero.classList.remove('sp');
    void zero.offsetWidth;
    zero.classList.add('sp');
    $('top').style.background = bg;
    $('zh').textContent = h ? `${label(ring)}, ${taka(lowest(ring))}। আবার চাপুন` : 'শূন্যটা চাপুন, আংটি বদলাবে';
    preload();
  };
  if (document.readyState === 'complete') preload();
  else addEventListener('load', preload);
}

/* Countdown to midnight in Dhaka */
const END = Date.UTC(2026, 11, 31, 18);
function tick() {
  let s = Math.max(0, Math.floor((END - Date.now()) / 1000));
  if (!s) {
    $('cd').replaceChildren(el('span', '', '২০২৭ চলে এসেছে। নতুন বছরের শুভেচ্ছা।'));
    clearInterval(timer);
    return;
  }
  const parts: HTMLElement[] = [el('span', 'cd__t', '২০২৬ শেষ হতে')];
  for (const [name, unit] of [['দিন', 86400], ['ঘণ্টা', 3600], ['মিনিট', 60], ['সেকেন্ড', 1]] as const) {
    const v = Math.floor(s / unit);
    s -= v * unit;
    const p = el('span');
    put(p, el('b', '', bn(v)), name);
    parts.push(p);
  }
  $('cd').replaceChildren(...parts);
}
const timer = setInterval(tick, 1000);
tick();

/* Ring finder */
const QUESTIONS: ['c' | 'p' | 's', string, [string, string][]][] = [
  ['c', 'কোন রং?', [['', 'সব'], ['r', 'লাল'], ['k', 'কালো'], ['w', 'সাদা'], ['g', 'সবুজ বা সোনালি'], ['n', 'পাথর ছাড়া']]],
  ['p', 'কত টাকার মধ্যে?', [['', 'সব'], ['5000', '৫,০০০'], ['7000', '৭,০০০'], ['10000', '১০,০০০']]],
  ['s', 'কোন সাইজ?', [['', 'জানি না'], ...[6, 7, 8, 9, 10, 11, 12].map((n): [string, string] => [`US ${n}`, `US ${n}`]), [FREE, 'ফ্রি সাইজ']]],
];
const answers = { c: '', p: '', s: '' };
function results() {
  const { c, p, s } = answers;
  const isFree = (r: PageRing) => r.sizes.some((x) => x.s === FREE);
  let list = RINGS.filter(
    (r) =>
      (!c || r.color === c) &&
      (!p || lowest(r) <= Number(p) * 100) &&
      (!s || r.sizes.some((x) => x.s === s) || (s !== FREE && isFree(r))),
  );
  if (!list.length) {
    const none = el('div');
    const a = el('a', 'bt', 'ওয়েবসাইটে সব আংটি দেখুন');
    a.href = '/shop' + (s ? '?size=' + encodeURIComponent(s) : '');
    a.style.marginTop = '14px';
    put(none, el('h3', '', 'এই তিনটা একসাথে এখানে নেই।'), a);
    $('qr').replaceChildren(none);
    return;
  }
  if (!c && !p && !s) {
    const first = FIRST_ART.flatMap((art) => byArt(art) ?? []);
    list = [...first, ...list.filter((r) => !first.includes(r))];
  }
  $('qr').replaceChildren(...list.slice(0, 8).map((r) => card(r, s)));
}
for (const [key, title, options] of QUESTIONS) {
  const f = el('fieldset');
  const row = el('div', 'ch');
  for (const [value, name] of options) {
    const b = el('button', '', name);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(answers[key] === value));
    b.onclick = () => {
      answers[key] = value;
      for (const other of row.children) other.setAttribute('aria-pressed', String(other === b));
      results();
    };
    put(row, b);
  }
  put(f, el('legend', '', title), row);
  put($('qz'), f);
}
results();

/* Ring battle */
const COUNT_WORD: Record<number, string> = { 1: 'একবার', 2: 'দুইবার', 3: 'তিনবার', 4: 'চারবার', 5: 'পাঁচবার', 6: 'ছয়বার' };
let rivals: PageRing[] = [];
let champion: PageRing;
let round = 0;
const shuffle = <T,>(items: T[]) => {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};
function startDuel() {
  const main = DUEL_ART.flatMap((art) => byArt(art) ?? []);
  const others = RINGS.filter((r) => !main.includes(r));
  const pool = [...shuffle(main), ...shuffle(others)].slice(0, 7);
  champion = pool[0]!;
  rivals = pool.slice(1);
  round = 0;
  $('ds').textContent = `দুটোর মধ্যে যেটা বেশি ভালো লাগে সেটা চাপুন। ${COUNT_WORD[rivals.length] ?? ''} চাপলেই জানবেন আপনার আংটি কোনটা।`;
  $('wn').hidden = true;
  $('vs').hidden = $('dt').hidden = false;
  showPair();
}
function showPair() {
  const side = (r: PageRing) => {
    const b = el('button');
    b.type = 'button';
    put(b, picture(r), el('p', '', r.name));
    b.setAttribute('aria-label', label(r));
    b.onclick = () => {
      champion = r;
      round++;
      if (round < rivals.length) {
        showPair();
        $('vs').querySelector('button')?.focus({ preventScroll: true });
      } else showWinner();
    };
    return b;
  };
  $('vs').replaceChildren(side(champion), el('b', '', 'না'), side(rivals[round]!));
  $('dt').replaceChildren(...rivals.map((_, i) => el('i', i < round ? 'on' : '')));
}
function showWinner() {
  $('vs').hidden = $('dt').hidden = true;
  const r = champion;
  const info = el('div');
  const heading = el('h3', '', 'আপনার আংটি: ' + label(r));
  heading.tabIndex = -1;
  const row = el('div', 'row');
  const keep = el('button', 'win__keep', 'বাছাইয়ে রাখুন');
  keep.type = 'button';
  keep.onclick = () => {
    add(r, r.sizes[0]!);
    keep.textContent = 'রাখা হয়েছে';
    keep.disabled = true;
  };
  const view = el('a', 'bt w', 'ওয়েবসাইটে দেখুন');
  view.href = '/product/' + r.slug;
  const again = el('button', 'win__again', 'আবার খেলুন');
  again.type = 'button';
  again.onclick = startDuel;
  put(row, keep, view, again);
  put(info, heading, el('p', 'win__note', 'সব লড়াই শেষে এটাই জিতেছে।'), el('p', 'pr', taka(lowest(r))), row);
  $('wn').replaceChildren(picture(r), info);
  $('wn').hidden = false;
  heading.focus({ preventScroll: true });
}
if (RINGS.length > 1) startDuel();
else $('lorai').hidden = true;

/* Finger size: paper length in mm to a US size */
const SIZES: [number, number][] = [[51.9, 6], [54.4, 7], [57, 8], [59.5, 9], [62.1, 10], [65, 11], [67.5, 12], [69.7, 13]];
const slider = $<HTMLInputElement>('mm');
function showSize() {
  const m = Number(slider.value);
  const us = SIZES.reduce((a, x) => (Math.abs(x[0] - m) < Math.abs(a[0] - m) ? x : a))[1];
  slider.setAttribute('aria-valuetext', `${bn(m)} মিলিমিটার, US ${us}`);
  $('mv').textContent = bn(m) + ' মিমি';
  $('us').textContent = 'US ' + us;
  $<HTMLAnchorElement>('ul').href = '/shop?size=US%20' + us;
  $('ul').textContent = `US ${us} এর সব আংটি দেখুন`;
  const w = 70 + (m - 50) * 3.6;
  $('fs').innerHTML = `<path d="M${200 - w / 2} 370V120a${w / 2} ${w / 2 + 18} 0 0 1 ${w} 0V370Z" fill="#D79A6D"/><path d="M${200 - w * 0.3} 112a${w * 0.3} ${w * 0.36} 0 0 1 ${w * 0.6} 0v22a${w * 0.3} 14 0 0 1 ${-w * 0.6} 0Z" fill="#F0C3A3"/><path d="M${200 - w / 2} 196q${w / 2} 16 ${w} 0M${200 - w / 2} 208q${w / 2} 16 ${w} 0" stroke="#B87B50" stroke-width="3" fill="none"/><rect x="${200 - w / 2 - 9}" y="262" width="${w + 18}" height="34" rx="10" fill="#E9EBEE"/><rect x="${200 - w / 2 - 9}" y="284" width="${w + 18}" height="12" rx="6" fill="#9b9ea3"/><rect x="${200 - w * 0.27}" y="238" width="${w * 0.54}" height="76" rx="14" fill="#C9CDD2"/><rect x="${200 - w * 0.2}" y="247" width="${w * 0.4}" height="58" rx="10" fill="#A3121A"/><path d="M${200 - w * 0.13} 256h${w * 0.12}l-${w * 0.05} 22h-${w * 0.09}Z" fill="#fff" opacity=".35"/>`;
}
slider.oninput = showSize;
showSize();

/* Scratch card */
const canvas = $<HTMLCanvasElement>('cv');
const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
let scratch: 'closed' | 'rubbing' | 'touched' | 'open' = 'closed';
let moves = 0;
function cover() {
  const b = canvas.getBoundingClientRect();
  if (!b.width || scratch !== 'closed') return;
  canvas.width = b.width;
  canvas.height = b.height;
  const g = ctx.createLinearGradient(0, 0, b.width, b.height);
  for (const [at, colour] of [[0, '#b9bdc4'], [0.3, '#f1f3f5'], [0.55, '#a4a9b1'], [0.8, '#e3e6ea'], [1, '#9a9fa8']] as const) g.addColorStop(at, colour);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, b.width, b.height);
  ctx.fillStyle = '#3b3f46';
  ctx.font = `700 ${Math.round(b.width / 13)}px "Anek Bangla Variable",sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('এখানে ঘষুন', b.width / 2, b.height / 2 + 10);
}
function reveal() {
  scratch = 'open';
  canvas.style.opacity = '0';
  canvas.style.pointerEvents = 'none';
  $<HTMLButtonElement>('sb').disabled = true;
  $('sb').textContent = 'কার্ড খুলে গেছে';
}
function rub(e: PointerEvent) {
  if (scratch !== 'rubbing') return;
  const b = canvas.getBoundingClientRect();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  // The canvas keeps its first size, so scale if the screen was turned since.
  ctx.arc(((e.clientX - b.left) * canvas.width) / b.width, ((e.clientY - b.top) * canvas.height) / b.height, canvas.width / 13, 0, 7);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  if (++moves % 12) return;
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let clear = 0;
  let seen = 0;
  for (let i = 3; i < px.length; i += 160) {
    seen++;
    if (!px[i]) clear++;
  }
  if (clear / seen > 0.45) reveal();
}
canvas.onpointerdown = (e) => {
  scratch = 'rubbing';
  canvas.setPointerCapture(e.pointerId);
  rub(e);
};
canvas.onpointermove = rub;
canvas.onpointerup = canvas.onpointercancel = () => {
  if (scratch === 'rubbing') scratch = 'touched';
};
$('sb').onclick = reveal;
cover();
void document.fonts?.ready.then(cover);
addEventListener('resize', cover);

/* Member tray, message and the bar at the bottom */
const chosen = () => state.picks.flatMap((c) => resolve(c) ?? []);
function update() {
  const picks = chosen();
  const n = picks.length;
  const sum = picks.reduce((a, c) => a + c.size.p, 0);

  const slots = Array.from({ length: 5 }, (_, i) => {
    const c = picks[i];
    const b = el('button', c ? 'f' + (c.ring.photo ? ' ph' : '') : '', c ? null : '+');
    b.type = 'button';
    if (c) {
      const img = el('img');
      img.src = c.ring.src;
      img.alt = '';
      put(b, img);
      b.setAttribute('aria-label', label(c.ring) + ' সরান');
      b.onclick = () => {
        state.picks.splice(i, 1);
        update();
        $('sl').querySelectorAll('button')[i]?.focus({ preventScroll: true });
      };
    } else {
      b.setAttribute('aria-label', 'আংটি যোগ করুন');
      b.onclick = () => {
        const left = RINGS.filter((r) => !state.picks.some((p) => p.id === r.id));
        const r = left[Math.floor(Math.random() * left.length)];
        if (r) add(r, r.sizes[0]!);
        $('sl').querySelectorAll('button')[i]?.focus({ preventScroll: true });
      };
    }
    return b;
  });
  $('sl').replaceChildren(...slots);

  const pct = data.memberPercent;
  $('mt').textContent = n ? taka(sum) : '০ টাকা';
  $('mn').textContent =
    n >= 5
      ? `কার্ড আপনার। এক বছর সব আংটিতে ${bn(pct)}% কম, মানে ১০,০০০ টাকার আংটিতে ${taka(pct * 100 * 100)} বাঁচবে।`
      : `আর ${bn(5 - n)}টা আংটি হলেই কার্ড।`;
  $('mc').classList.toggle('on', n >= 5);
  $('mm2').textContent = state.cardName || 'আপনার নাম';

  const lines = ['আসসালামু আলাইকুম, রিংহাট থেকে আংটি নিতে চাই।', ''];
  if (n) {
    picks.forEach((c, i) => lines.push(`${bn(i + 1)}. #${c.ring.code} ${c.ring.name}, ${sizeName(c.size.s)}, ${taka(c.size.p)}`));
    lines.push('', 'মোট: ' + taka(sum));
  } else lines.push('আংটির নম্বর: ', 'সাইজ: ');
  if (n >= 5) lines.push(state.cardName ? 'মেম্বার কার্ডে নাম: ' + state.cardName : 'মেম্বার কার্ড চাই');
  if (state.name) lines.push('নাম: ' + state.name);
  if (state.district) lines.push('জেলা: ' + state.district);
  const message = lines.join('\n');
  $('mg').textContent = message;
  document.querySelectorAll<HTMLAnchorElement>('.wa').forEach((a) => {
    a.href = `https://wa.me/${data.whatsapp}?text=${encodeURIComponent(message)}`;
  });
  document.querySelectorAll<HTMLButtonElement>('.web').forEach((b) => (b.hidden = !n));
  $('bar').classList.toggle('has', n > 0);
  $('bt').textContent = n ? `${bn(n)}টা বাছা, ${taka(sum)}` : 'এখনো কিছু বাছেননি';
  $('bw').textContent = n ? 'WhatsApp এ অর্ডার' : 'WhatsApp';
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch {
    // Private mode: the choices still work on this page.
  }
}

document.querySelectorAll('.wa').forEach((a) => a.addEventListener('click', () => logPick('whatsapp', chosen().map((c) => c.size.v))));
// Puts every chosen ring in the shop cart (never twice) and opens checkout.
document.querySelectorAll('.web').forEach((b) =>
  b.addEventListener('click', () => {
    const picks = chosen();
    if (!picks.length) return;
    logPick('website', picks.map((c) => c.size.v));
    for (const v of new Set(picks.map((c) => c.size.v))) {
      const same = picks.filter((c) => c.size.v === v);
      const inCart = cart.items().find((i) => i.variantId === v)?.quantity ?? 0;
      if (same.length > inCart) cart.add(cartItem(same[0]!.ring, same[0]!.size), same.length - inCart);
    }
    location.href = '/checkout';
  }),
);

for (const [id, key] of [['nm', 'cardName'], ['on', 'name'], ['od', 'district']] as const) {
  const input = $<HTMLInputElement>(id);
  input.value = state[key];
  input.oninput = () => {
    state[key] = input.value.trim();
    update();
  };
}
$('cp').onclick = async () => {
  let ok = false;
  try {
    await navigator.clipboard.writeText($('mg').textContent!);
    ok = true;
  } catch {
    // Clipboard blocked: ask the visitor to copy by hand.
  }
  $('cp').textContent = ok ? 'কপি হয়েছে' : 'লেখাটা চেপে ধরে কপি করুন';
  setTimeout(() => ($('cp').textContent = 'মেসেজ কপি'), 2400);
};
update();
