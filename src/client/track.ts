// GA4 ecommerce events. Does nothing when Google Analytics is not set up.
type Item = { item_id: string; item_name: string; item_variant?: string | null; price: number; quantity?: number };

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

export function track(event: 'view_item' | 'add_to_cart' | 'begin_checkout' | 'purchase', params: { value: number; items?: Item[]; transaction_id?: string }) {
  try {
    window.gtag?.('event', event, { currency: 'BDT', ...params });
  } catch {
    // Analytics must never break shopping.
  }
}

/** Poisha to Taka for analytics values. */
export const taka = (minor: number) => Math.round(minor) / 100;
