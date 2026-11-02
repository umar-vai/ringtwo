import type { CheckoutRequest } from '../domain/checkout';
import { zoneForDistrict } from '../domain/bd';
import { hmacHex, sealCustomer, sha256Hex } from '../domain/crypto';
import {
  canTransition,
  quoteCart,
  restocksOn,
  type OrderStatus,
  type PricedVariant,
  type Quote,
  type QuoteProblem,
} from '../domain/order';

export type OrderSource = 'website' | 'whatsapp' | 'messenger' | 'direct';

export type OrderSecrets = { CUSTOMER_DATA_KEY?: string; PHONE_HASH_SECRET?: string };

export type CreateOrderResult =
  | { status: 'created' | 'replayed'; orderId: string; reference: string; totalMinor: number }
  | { status: 'unavailable'; problems: QuoteProblem[] }
  | { status: 'price_changed' }
  | { status: 'key_conflict' }
  | { status: 'shipping_unavailable' };

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,100}$/;

export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && IDEMPOTENCY_KEY.test(value);
}

/** Loads current prices and stock for the given variants straight from D1. */
export async function loadPricedVariants(db: D1Database, ids: string[]): Promise<Map<string, PricedVariant>> {
  if (!ids.length) return new Map();
  const { results } = await db
    .prepare(
      `SELECT v.id, v.sku, p.title, v.ring_size AS ringSize, v.price_minor AS priceMinor,
              v.stock, p.status = 'active' AS active
       FROM variants v JOIN products p ON p.id = v.product_id
       WHERE v.id IN (${ids.map(() => '?').join(',')})`,
    )
    .bind(...ids)
    .all<Omit<PricedVariant, 'active'> & { active: number }>();
  return new Map(results.map((r) => [r.id, { ...r, active: Boolean(r.active) }]));
}

export async function shippingFee(db: D1Database, zone: string): Promise<number | null> {
  const row = await db
    .prepare('SELECT fee_minor AS fee FROM shipping_zones WHERE code = ? AND active = 1')
    .bind(zone)
    .first<{ fee: number }>();
  return row ? row.fee : null;
}

export async function quoteForCheckout(db: D1Database, req: Pick<CheckoutRequest, 'lines'>, zone: string) {
  const fee = await shippingFee(db, zone);
  if (fee === null) return { ok: false as const, shipping: false as const };
  const variants = await loadPricedVariants(db, req.lines.map((l) => l.variantId));
  return { ...quoteCart(req.lines, variants, fee), shipping: true as const };
}

function newReference(): string {
  // RH + 7 chars of Crockford base32: short enough to read over the phone.
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const bytes = crypto.getRandomValues(new Uint8Array(7));
  return 'RH' + Array.from(bytes, (b) => alphabet[b % 32]).join('');
}

async function findByKey(db: D1Database, key: string) {
  return db
    .prepare(
      `SELECT r.request_hash AS requestHash, o.id AS orderId, o.reference, o.total_minor AS totalMinor
       FROM order_requests r JOIN orders o ON o.id = r.order_id WHERE r.key = ?`,
    )
    .bind(key)
    .first<{ requestHash: string; orderId: string; reference: string; totalMinor: number }>();
}

/**
 * Creates a COD order in one D1 batch (a single transaction): order header,
 * idempotency row, line snapshots, stock decrements and the first event.
 *
 * Safety comes from the database, not from the checks before the write:
 *  - variants.stock has CHECK (stock >= 0), so overselling aborts the batch;
 *  - the order_lines trigger aborts if a price changed since the quote;
 *  - order_requests.key is the primary key, so a double submit cannot
 *    create a second order.
 */
export async function createOrder(
  db: D1Database,
  secrets: OrderSecrets,
  req: CheckoutRequest,
  idempotencyKey: string,
  opts: { source?: OrderSource; actor?: string } = {},
): Promise<CreateOrderResult> {
  const source = opts.source ?? 'website';
  const actor = opts.actor ?? 'checkout';
  if (!isIdempotencyKey(idempotencyKey)) throw new Error('invalid_idempotency_key');
  const requestHash = await sha256Hex(JSON.stringify(req));

  const replay = async (): Promise<CreateOrderResult | null> => {
    const existing = await findByKey(db, idempotencyKey);
    if (!existing) return null;
    if (existing.requestHash !== requestHash) return { status: 'key_conflict' };
    return { status: 'replayed', orderId: existing.orderId, reference: existing.reference, totalMinor: existing.totalMinor };
  };

  const earlier = await replay();
  if (earlier) return earlier;

  const zone = zoneForDistrict(req.customer.districtCode);
  const priced = await quoteForCheckout(db, req, zone);
  if (!priced.shipping) return { status: 'shipping_unavailable' };
  if (!priced.ok) return { status: 'unavailable', problems: priced.problems };
  const quote: Quote = priced.quote;

  const orderId = crypto.randomUUID();
  const reference = newReference();
  const now = new Date().toISOString();
  const customerCipher = await sealCustomer(req.customer, orderId, secrets.CUSTOMER_DATA_KEY);
  const phoneHash = await hmacHex(secrets.PHONE_HASH_SECRET, req.customer.phone);

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO orders (id, reference, status, source, payment_method, subtotal_minor, shipping_minor,
           discount_minor, total_minor, shipping_zone, district_code, customer_cipher, phone_hash, created_at, updated_at)
         VALUES (?, ?, 'pending', ?, 'cod', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        orderId, reference, source, quote.subtotalMinor, quote.shippingMinor, quote.discountMinor, quote.totalMinor,
        zone, req.customer.districtCode, customerCipher, phoneHash, now, now,
      ),
    db
      .prepare('INSERT INTO order_requests (key, request_hash, order_id, created_at) VALUES (?, ?, ?, ?)')
      .bind(idempotencyKey, requestHash, orderId, now),
  ];

  quote.lines.forEach((line, i) => {
    stmts.push(
      db
        .prepare(
          `INSERT INTO order_lines (order_id, line_no, variant_id, sku, title, ring_size, quantity, unit_price_minor, line_total_minor)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(orderId, i + 1, line.variantId, line.sku, line.title, line.ringSize, line.quantity, line.unitPriceMinor, line.lineTotalMinor),
      db.prepare('UPDATE variants SET stock = stock - ? WHERE id = ?').bind(line.quantity, line.variantId),
      db
        .prepare(
          `INSERT INTO stock_movements (id, variant_id, delta, reason, order_id, actor, created_at)
           VALUES (?, ?, ?, 'order', ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), line.variantId, -line.quantity, orderId, actor, now),
    );
  });

  stmts.push(
    db
      .prepare(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, created_at)
         VALUES (?, ?, NULL, 'pending', ?, ?)`,
      )
      .bind(crypto.randomUUID(), orderId, actor, now),
    refreshInStock(db, quote.lines.map((l) => l.variantId)),
  );

  try {
    await db.batch(stmts);
    return { status: 'created', orderId, reference, totalMinor: quote.totalMinor };
  } catch (err) {
    // A concurrent submit with the same key may have won the race.
    const raced = await replay();
    if (raced) return raced;
    const message = String((err as Error)?.message ?? err);
    if (message.includes('price_changed')) return { status: 'price_changed' };
    if (message.includes('variants_stock_check') || message.includes('CHECK constraint failed')) {
      const again = await quoteForCheckout(db, req, zone);
      if (again.shipping && !again.ok) return { status: 'unavailable', problems: again.problems };
    }
    throw err;
  }
}

/** Keeps products.in_stock in sync for the products owning these variants. */
function refreshInStock(db: D1Database, variantIds: string[]): D1PreparedStatement {
  const marks = variantIds.map(() => '?').join(',');
  return db
    .prepare(
      `UPDATE products SET in_stock = EXISTS (SELECT 1 FROM variants v WHERE v.product_id = products.id AND v.stock > 0)
       WHERE id IN (SELECT product_id FROM variants WHERE id IN (${marks}))`,
    )
    .bind(...variantIds);
}

export type TransitionResult = { status: 'ok' } | { status: 'invalid' } | { status: 'stale' };

/**
 * Moves an order to a new status with optimistic locking on orders.version.
 * Every statement is gated on the order still being in (from, version), so
 * a stale admin tab changes nothing. Pre-shipment cancellation returns stock.
 */
export async function transitionOrder(
  db: D1Database,
  orderId: string,
  from: OrderStatus,
  to: OrderStatus,
  expectedVersion: number,
  actor: string,
  note: string | null = null,
): Promise<TransitionResult> {
  if (!canTransition(from, to)) return { status: 'invalid' };
  const now = new Date().toISOString();
  const gate = 'EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = ? AND version = ?)';
  const g = [orderId, from, expectedVersion] as const;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, note, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${gate}`,
      )
      .bind(crypto.randomUUID(), orderId, from, to, actor, note, now, ...g),
  ];

  if (restocksOn(from, to)) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO stock_movements (id, variant_id, delta, reason, order_id, actor, created_at)
           SELECT lower(hex(randomblob(16))), l.variant_id, l.quantity, 'cancel', l.order_id, ?, ?
           FROM order_lines l WHERE l.order_id = ? AND ${gate}`,
        )
        .bind(actor, now, orderId, ...g),
      db
        .prepare(
          `UPDATE variants SET stock = stock + l.qty
           FROM (SELECT variant_id, SUM(quantity) AS qty FROM order_lines WHERE order_id = ? GROUP BY variant_id) AS l
           WHERE variants.id = l.variant_id AND ${gate}`,
        )
        .bind(orderId, ...g),
      db
        .prepare(
          `UPDATE products SET in_stock = EXISTS (SELECT 1 FROM variants v WHERE v.product_id = products.id AND v.stock > 0)
           WHERE id IN (SELECT v.product_id FROM order_lines l JOIN variants v ON v.id = l.variant_id WHERE l.order_id = ?)`,
        )
        .bind(orderId),
    );
  }

  // Last: flips the status, which closes the gate for any repeat of this call.
  stmts.push(
    db
      .prepare(`UPDATE orders SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND status = ? AND version = ?`)
      .bind(to, now, ...g),
  );

  const results = await db.batch(stmts);
  return results.at(-1)?.meta.changes === 1 ? { status: 'ok' } : { status: 'stale' };
}
