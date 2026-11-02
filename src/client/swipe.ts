// Swipe on touch screens and grab-and-drag with a mouse to move a slider one
// step. A drag that moved the slider does not also count as a click.
export function onSwipe(el: HTMLElement, step: (dir: 1 | -1) => void, threshold = 50) {
  let x = 0;
  let active = false;
  let swiped = false;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    active = true;
    swiped = false;
    x = e.clientX;
    if (e.pointerType === 'mouse') el.style.cursor = 'grabbing';
  });
  el.addEventListener('dragstart', (e) => e.preventDefault());
  const end = (e: PointerEvent) => {
    if (!active) return;
    active = false;
    el.style.cursor = '';
    const dx = e.clientX - x;
    if (Math.abs(dx) > threshold) {
      swiped = true;
      step(dx < 0 ? 1 : -1);
    }
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', () => {
    active = false;
    el.style.cursor = '';
  });
  el.addEventListener(
    'click',
    (e) => {
      if (swiped) {
        e.preventDefault();
        e.stopPropagation();
        swiped = false;
      }
    },
    true,
  );
}
