// Gold confetti for the one rare moment that earns it: an order was just placed.
// Decorative only, and skipped for reduced motion.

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
  // From the headline, straight up and out.
  burst(from.left + from.width / 2, from.top + from.height / 2, 70, -Math.PI / 2, Math.PI * 1.3, 15 * scale);
  // Two cannons from the lower corners towards the middle.
  burst(0, H, 90, -Math.PI / 3, 0.7, 24 * scale);
  burst(W, H, 90, (-2 * Math.PI) / 3, 0.7, 24 * scale);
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

/** Throws confetti once, starting from the given element. */
export function celebrate(from: Element) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:100';
  document.body.appendChild(canvas);
  confetti(canvas, from.getBoundingClientRect());
  setTimeout(() => canvas.remove(), 2700);
}
