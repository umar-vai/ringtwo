// Shop events for Google Analytics 4 and the Meta Pixel. Each one does
// nothing when that tool is not set up, and errors never reach the shopper.
type Item = { item_id: string; item_name: string; item_variant?: string | null; price: number; quantity?: number };
type Event = 'view_item' | 'add_to_cart' | 'begin_checkout' | 'purchase';

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
  }
}

// The same moments under Meta's standard event names.
const META: Record<Event, string> = {
  view_item: 'ViewContent',
  add_to_cart: 'AddToCart',
  begin_checkout: 'InitiateCheckout',
  purchase: 'Purchase',
};

export function track(event: Event, params: { value: number; items?: Item[]; transaction_id?: string }) {
  try {
    window.gtag?.('event', event, { currency: 'BDT', ...params });
  } catch {
    // Analytics must never break shopping.
  }
  try {
    const items = params.items ?? [];
    window.fbq?.(
      'track',
      META[event],
      {
        currency: 'BDT',
        value: params.value,
        content_type: 'product',
        content_ids: items.map((i) => i.item_id),
        contents: items.map((i) => ({ id: i.item_id, quantity: i.quantity ?? 1, item_price: i.price })),
        num_items: items.reduce((n, i) => n + (i.quantity ?? 1), 0) || undefined,
      },
      // The order number lets Meta drop a duplicate if the page is reloaded.
      params.transaction_id ? { eventID: params.transaction_id } : undefined,
    );
  } catch {
    // Same: never break shopping.
  }
}

/** Poisha to Taka for analytics values. */
export const taka = (minor: number) => Math.round(minor) / 100;
