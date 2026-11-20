// Drag and drop ordering for the admin panel. Works with a mouse and with a
// finger. Mark a list with data-sortable, give each item data-id, and put
// data-drag-handle on the part people grab (the whole item if there is none).
// When the item is dropped, the new order is posted to the same page as
// action=reorder with ids="a,b,c".

const ITEM = '[data-id]';

function bind(list: HTMLElement) {
  // The browser's own image dragging would fight with ours.
  list.addEventListener('dragstart', (e) => e.preventDefault());
  list.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 && down.pointerType === 'mouse') return;
    const target = down.target as HTMLElement;
    if (target.closest('input, textarea, select, a, button:not([data-drag-handle])')) return;
    const item = target.closest<HTMLElement>(ITEM);
    if (!item || item.parentElement !== list) return;
    const handle = target.closest('[data-drag-handle]');
    if (!handle && item.querySelector('[data-drag-handle]')) return;

    const startX = down.clientX;
    const startY = down.clientY;
    const startOrder = ids();
    let moving = false;
    let grabX = 0;
    let grabY = 0;

    function ids() {
      return [...list.children].filter((c) => c.matches(ITEM)).map((c) => (c as HTMLElement).dataset.id!);
    }

    function follow(e: PointerEvent) {
      item!.style.transform = '';
      const r = item!.getBoundingClientRect();
      item!.style.transform = `translate(${e.clientX - grabX - r.left}px, ${e.clientY - grabY - r.top}px)`;
    }

    function move(e: PointerEvent) {
      if (!moving) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;
        moving = true;
        const r = item!.getBoundingClientRect();
        grabX = startX - r.left;
        grabY = startY - r.top;
        item!.classList.add('is-dragging');
        item!.style.pointerEvents = 'none';
        list.classList.add('is-sorting');
      }
      e.preventDefault();
      follow(e);
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(ITEM);
      if (over && over !== item && over.parentElement === list) {
        const before = !!(item!.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING);
        list.insertBefore(item!, before ? over.nextSibling : over);
        follow(e);
      }
      // Scroll the page when the finger nears the top or bottom edge.
      if (e.clientY < 70) window.scrollBy(0, -12);
      else if (e.clientY > window.innerHeight - 70) window.scrollBy(0, 12);
    }

    async function end(e: PointerEvent) {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!moving) return;
      // The click that follows a drag must not press a button under the finger.
      window.addEventListener('click', (c) => c.stopPropagation(), { capture: true, once: true });
      item!.style.transform = '';
      item!.style.pointerEvents = '';
      item!.classList.remove('is-dragging');
      list.classList.remove('is-sorting');
      const order = ids();
      if (e.type === 'pointercancel' || order.join() === startOrder.join()) return;
      list.classList.add('is-saving');
      try {
        const body = new FormData();
        body.set('action', 'reorder');
        body.set('ids', order.join(','));
        const res = await fetch(location.pathname, { method: 'POST', body });
        if (!res.ok) throw new Error(String(res.status));
        list.dispatchEvent(new CustomEvent('sorted', { bubbles: true, detail: order }));
      } catch {
        alert('The new order could not be saved. The page will reload.');
        location.reload();
      } finally {
        list.classList.remove('is-saving');
      }
    }

    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
}

document.querySelectorAll<HTMLElement>('[data-sortable]').forEach(bind);
