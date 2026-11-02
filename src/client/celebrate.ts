// A short burst of gold sparks from a button when a ring goes into the cart.
// Purely decorative: skipped for reduced motion, never blocks for long.

const COLORS = ['#f1dcab', '#e2c07c', '#d4a956', '#ffffff'];

/** Plays the burst and resolves when it is far enough along to move on. */
export function celebrate(from: Element, wait = 450): Promise<void> {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('animate' in document.body)) return Promise.resolve();
  const r = from.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:1000;overflow:hidden';
  document.body.appendChild(layer);

  for (let i = 0; i < 28; i++) {
    const spark = document.createElement('span');
    const size = 5 + Math.random() * 6;
    const round = Math.random() > 0.5;
    spark.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${size}px;height:${round ? size : size * 0.45}px;border-radius:${round ? '50%' : '1px'};background:${COLORS[i % COLORS.length]};box-shadow:0 0 6px rgb(226 192 124 / 0.8)`;
    layer.appendChild(spark);
    const angle = (Math.PI * 2 * i) / 28 + Math.random() * 0.4;
    const dist = 60 + Math.random() * 90;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist - 40;
    spark.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0.4) rotate(0deg)', opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1) rotate(${Math.random() * 360}deg)`, opacity: 1, offset: 0.55 },
        { transform: `translate(calc(-50% + ${dx * 1.15}px), calc(-50% + ${dy + 70}px)) scale(0.6) rotate(${Math.random() * 540}deg)`, opacity: 0 },
      ],
      { duration: 900 + Math.random() * 300, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' },
    );
  }
  // A quick "pop" on the button itself.
  from.animate([{ transform: 'scale(1)' }, { transform: 'scale(0.94)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'ease-out' });
  setTimeout(() => layer.remove(), 1400);
  return new Promise((resolve) => setTimeout(resolve, wait));
}
