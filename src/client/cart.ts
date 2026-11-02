// Browser cart. Stores only what the drawer needs to draw itself; prices shown
// at checkout always come from the server (/api/cart/quote).
import { celebrate } from './celebrate';
import { taka, track } from './track';

export type CartItem = {
  variantId: string;
  quantity: number;
  title: string;
  size: string | null;
  slug: string;
  image: string | null;
  priceMinor: number; // display only, refreshed from the server quote
};

const KEY = 'rh-cart-v1';
const MAX_QTY = 20;

function read(): CartItem[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function write(items: CartItem[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    // Private mode or storage full: the cart still works for this page view.
  }
  memory = items;
  document.dispatchEvent(new CustomEvent('cart:change', { detail: items }));
}

let memory: CartItem[] | null = null;

export const cart = {
  items(): CartItem[] {
    return (memory ??= read());
  },
  count(): number {
    return this.items().reduce((n, i) => n + i.quantity, 0);
  },
  add(item: Omit<CartItem, 'quantity'>, quantity = 1) {
    track('add_to_cart', {
      value: taka(item.priceMinor * quantity),
      items: [{ item_id: item.variantId, item_name: item.title, item_variant: item.size, price: taka(item.priceMinor), quantity }],
    });
    const items = this.items().map((i) => ({ ...i }));
    const found = items.find((i) => i.variantId === item.variantId);
    if (found) found.quantity = Math.min(found.quantity + quantity, MAX_QTY);
    else items.push({ ...item, quantity });
    write(items);
  },
  /** Buy now: puts the ring in the cart (once, not again on a second tap) and opens checkout. */
  async buyNow(item: Omit<CartItem, 'quantity'>, from?: Element) {
    if (!this.items().some((i) => i.variantId === item.variantId)) this.add(item);
    if (from) await celebrate(from, 'দারুণ পছন্দ!', 1300);
    location.href = '/checkout';
  },
  setQuantity(variantId: string, quantity: number) {
    const items = this.items()
      .map((i) => (i.variantId === variantId ? { ...i, quantity: Math.min(quantity, MAX_QTY) } : i))
      .filter((i) => i.quantity > 0);
    write(items);
  },
  remove(variantId: string) {
    write(this.items().filter((i) => i.variantId !== variantId));
  },
  clear() {
    write([]);
  },
  /** Applies server prices; writes only if something changed. */
  reprice(prices: Map<string, number>) {
    const items = this.items();
    if (items.every((i) => (prices.get(i.variantId) ?? i.priceMinor) === i.priceMinor)) return;
    write(items.map((i) => ({ ...i, priceMinor: prices.get(i.variantId) ?? i.priceMinor })));
  },
};

export function formatBdt(minor: number): string {
  return 'Tk ' + (minor / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

// Keep tabs in sync.
window.addEventListener('storage', (e) => {
  if (e.key === KEY) {
    memory = null;
    document.dispatchEvent(new CustomEvent('cart:change', { detail: cart.items() }));
  }
});
