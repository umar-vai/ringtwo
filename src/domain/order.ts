import { safeAdd } from './money';

export const MAX_LINES = 20;
export const MAX_QTY_PER_LINE = 20;

export type CartLine = { variantId: string; quantity: number };

/** Variant data as read from the database. Never built from client input. */
export type PricedVariant = {
  id: string;
  sku: string;
  title: string;
  ringSize: string | null;
  priceMinor: number;
  stock: number;
  active: boolean;
};

export type QuoteLine = {
  variantId: string;
  sku: string;
  title: string;
  ringSize: string | null;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
};

export type Quote = {
  lines: QuoteLine[];
  subtotalMinor: number;
  shippingMinor: number;
  discountMinor: number;
  totalMinor: number;
};

export type QuoteProblem = { variantId: string; reason: 'unavailable' | 'insufficient_stock'; available: number };

const ID = /^[A-Za-z0-9_-]{1,100}$/;

/** Validates the shape of a cart sent by the browser: ids and quantities only. */
export function parseCartLines(input: unknown): CartLine[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_LINES) {
    throw new Error('invalid_cart');
  }
  const seen = new Set<string>();
  return input.map((raw) => {
    const variantId = raw?.variantId;
    const quantity = raw?.quantity;
    if (
      typeof variantId !== 'string' ||
      !ID.test(variantId) ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_QTY_PER_LINE ||
      seen.has(variantId)
    ) {
      throw new Error('invalid_cart');
    }
    seen.add(variantId);
    return { variantId, quantity };
  });
}

/**
 * Prices a cart from database rows. Returns problems instead of a quote when
 * any line is unavailable, so the shopper can be told which size ran out.
 */
export function quoteCart(
  lines: CartLine[],
  variants: Map<string, PricedVariant>,
  shippingMinor: number,
): { ok: true; quote: Quote } | { ok: false; problems: QuoteProblem[] } {
  const problems: QuoteProblem[] = [];
  const quoted: QuoteLine[] = [];
  let subtotal = 0;
  for (const line of lines) {
    const v = variants.get(line.variantId);
    if (!v || !v.active) {
      problems.push({ variantId: line.variantId, reason: 'unavailable', available: 0 });
      continue;
    }
    if (v.stock < line.quantity) {
      problems.push({ variantId: line.variantId, reason: 'insufficient_stock', available: v.stock });
      continue;
    }
    const lineTotal = v.priceMinor * line.quantity;
    subtotal = safeAdd(subtotal, lineTotal);
    quoted.push({
      variantId: v.id,
      sku: v.sku,
      title: v.title,
      ringSize: v.ringSize,
      quantity: line.quantity,
      unitPriceMinor: v.priceMinor,
      lineTotalMinor: lineTotal,
    });
  }
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    quote: {
      lines: quoted,
      subtotalMinor: subtotal,
      shippingMinor,
      discountMinor: 0,
      totalMinor: safeAdd(subtotal, shippingMinor),
    },
  };
}

export type OrderStatus = 'pending' | 'confirmed' | 'packed' | 'shipped' | 'delivered' | 'cancelled' | 'returned';

const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['packed', 'cancelled'],
  packed: ['shipped', 'cancelled'],
  shipped: ['delivered', 'returned'],
  delivered: ['returned'],
  cancelled: [],
  returned: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Stock goes back on the shelf only when nothing left the shop. */
export function restocksOn(from: OrderStatus, to: OrderStatus): boolean {
  return to === 'cancelled' && ['pending', 'confirmed', 'packed'].includes(from);
}
