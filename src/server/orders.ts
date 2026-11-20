import type { CheckoutRequest } from '../domain/checkout';
import { zoneForDistrict } from '../domain/bd';
import { evaluateCoupon, type Coupon, type CouponProblem } from '../domain/coupon';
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
  | { status: 'shipping_unavailable' }
  | { status: 'coupon'; reason: CouponProblem }
  | { status: 'too_many' }
  | { status: 'invalid_total' };

/** Open website orders one phone number may have within a day, against fake order spam. */
export const MAX_OPEN_ORDERS_PER_PHONE = 3;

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
              v.stock, p.status = 'active' AND v.retired = 0 AS active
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

export async function loadCoupon(db: D1Database, code: string): Promise<Coupon | null> {
  const row = await db
    .prepare(
      `SELECT code, type, value, min_subtotal_minor AS minSubtotalMinor, max_discount_minor AS maxDiscountMinor,
              category_id AS categoryId, starts_at AS startsAt, ends_at AS endsAt, usage_limit AS usageLimit,
              used_count AS usedCount, once_per_customer AS oncePerCustomer, active
       FROM coupons WHERE code = ?`,
    )
    .bind(code)
    .first<Omit<Coupon, 'oncePerCustomer' | 'active'> & { oncePerCustomer: number; active: number }>();
  return row ? { ...row, oncePerCustomer: Boolean(row.oncePerCustomer), active: Boolean(row.active) } : null;
}

/**
 * Prices a cart with delivery and, if given, a coupon. Everything comes from
 * the database; the request only names variants, quantities and a code.
 */
export async function quoteForCheckout(
  db: D1Database,
  req: Pick<CheckoutRequest, 'lines'> & { couponCode?: string },
  zone: string,
  phoneHash?: string,
) {
  const fee = await shippingFee(db, zone);
  if (fee === null) return { ok: false as const, shipping: false as const };
  const variants = await loadPricedVariants(db, req.lines.map((l) => l.variantId));
  const result = quoteCart(req.lines, variants, fee);
  if (!result.ok || !req.couponCode) return { ...result, shipping: true as const };

  const coupon = await loadCoupon(db, req.couponCode);
  const ids = result.quote.lines.map((l) => l.variantId);
  const { results: cats } = await db
    .prepare(
      `SELECT v.id AS variantId, pc.category_id AS categoryId FROM variants v
       JOIN product_categories pc ON pc.product_id = v.product_id
       WHERE v.id IN (${ids.map(() => '?').join(',')})`,
    )
    .bind(...ids)
    .all<{ variantId: string; categoryId: string }>();
  const evaluated = evaluateCoupon(
    coupon,
    result.quote.lines.map((l) => ({ lineTotalMinor: l.lineTotalMinor, categoryIds: cats.filter((c) => c.variantId === l.variantId).map((c) => c.categoryId) })),
  );
  if (!evaluated.ok) return { ...result, shipping: true as const, couponProblem: evaluated.reason };
  if (coupon!.oncePerCustomer && phoneHash) {
    const used = await db.prepare('SELECT 1 FROM coupon_redemptions WHERE coupon_code = ? AND customer_key = ?').bind(coupon!.code, phoneHash).first();
    if (used) return { ...result, shipping: true as const, couponProblem: 'already_used' as CouponProblem };
  }
  const quote: Quote = {
    ...result.quote,
    discountMinor: evaluated.discountMinor,
    totalMinor: result.quote.subtotalMinor + result.quote.shippingMinor - evaluated.discountMinor,
  };
  return { ok: true as const, quote, shipping: true as const, coupon: coupon! };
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
/** An item sold in the shop that is not listed on the website. Staff type it in. */
export type ManualLine = { title: string; size: string | null; quantity: number; unitPriceMinor: number };
const MAX_MANUAL_UNIT_MINOR = 100_000_000; // Tk 1,000,000

export async function createOrder(
  db: D1Database,
  secrets: OrderSecrets,
  req: CheckoutRequest,
  idempotencyKey: string,
  opts: { source?: OrderSource; actor?: string; customerId?: string; confirmImmediately?: boolean; origin?: 'phone' | 'walk_in'; saleTotalMinor?: number; manualLines?: ManualLine[] } = {},
): Promise<CreateOrderResult> {
  const source = opts.source ?? 'website';
  const actor = opts.actor ?? 'checkout';
  const manual = opts.manualLines ?? [];
  if (manual.length + req.lines.length < 1 || manual.length + req.lines.length > 20 ||
      manual.some((m) => !m.title || m.title.length > 200 || (m.size !== null && m.size.length > 60) ||
        !Number.isSafeInteger(m.quantity) || m.quantity < 1 || m.quantity > 20 ||
        !Number.isSafeInteger(m.unitPriceMinor) || m.unitPriceMinor < 1 || m.unitPriceMinor > MAX_MANUAL_UNIT_MINOR)) {
    throw new Error('invalid_manual_order');
  }
  if (!isIdempotencyKey(idempotencyKey)) throw new Error('invalid_idempotency_key');
  if (!['website', 'whatsapp', 'messenger', 'direct'].includes(source) ||
      ((opts.confirmImmediately || opts.origin || opts.saleTotalMinor !== undefined || manual.length > 0) &&
        (source === 'website' || actor === 'checkout')) ||
      (opts.origin && source !== 'direct')) throw new Error('invalid_manual_order');
  // Preserve website idempotency compatibility across releases. Staff-only
  // receipt modes include their options in the immutable replay fingerprint.
  const requestHash = await sha256Hex(JSON.stringify(source === 'website' ? req :
    [req, source, Boolean(opts.confirmImmediately), opts.origin ?? null, opts.saleTotalMinor ?? null, ...(manual.length ? [manual] : [])]));

  const replay = async (): Promise<CreateOrderResult | null> => {
    const existing = await findByKey(db, idempotencyKey);
    if (!existing) return null;
    if (existing.requestHash !== requestHash) return { status: 'key_conflict' };
    return { status: 'replayed', orderId: existing.orderId, reference: existing.reference, totalMinor: existing.totalMinor };
  };

  const earlier = await replay();
  if (earlier) return earlier;

  const zone = zoneForDistrict(req.customer.districtCode);
  const phoneHash = await hmacHex(secrets.PHONE_HASH_SECRET, req.customer.phone);
  if (source === 'website') {
    // A bot can change its IP, but not easily its phone numbers: stop piling up
    // unconfirmed orders on one number. Staff orders are never limited.
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const open = await db
      .prepare("SELECT COUNT(*) AS n FROM orders WHERE phone_hash = ? AND status = 'pending' AND source = 'website' AND created_at > ?")
      .bind(phoneHash, since)
      .first<{ n: number }>();
    if ((open?.n ?? 0) >= MAX_OPEN_ORDERS_PER_PHONE) return { status: 'too_many' };
  }
  let quote: Quote;
  let coupon: Coupon | undefined;
  if (req.lines.length === 0) {
    // Only manual items: no stock, no coupon, just delivery on top.
    const fee = await shippingFee(db, zone);
    if (fee === null) return { status: 'shipping_unavailable' };
    quote = { lines: [], subtotalMinor: 0, shippingMinor: fee, discountMinor: 0, totalMinor: fee };
  } else {
    const priced = await quoteForCheckout(db, req, zone, phoneHash);
    if (!priced.shipping) return { status: 'shipping_unavailable' };
    if (!priced.ok) return { status: 'unavailable', problems: priced.problems };
    if ('couponProblem' in priced && priced.couponProblem) return { status: 'coupon', reason: priced.couponProblem };
    quote = priced.quote;
    coupon = 'coupon' in priced ? priced.coupon : undefined;
  }
  const manualSubtotal = manual.reduce((sum, m) => sum + m.quantity * m.unitPriceMinor, 0);
  if (!Number.isSafeInteger(manualSubtotal)) throw new Error('invalid_manual_order');
  quote = { ...quote, subtotalMinor: quote.subtotalMinor + manualSubtotal, totalMinor: quote.totalMinor + manualSubtotal };
  if (opts.saleTotalMinor !== undefined) {
    const max = quote.subtotalMinor + quote.shippingMinor;
    if (!Number.isSafeInteger(opts.saleTotalMinor) || opts.saleTotalMinor < 0 || opts.saleTotalMinor > max || coupon) {
      return { status: 'invalid_total' };
    }
    quote = { ...quote, discountMinor: max - opts.saleTotalMinor, totalMinor: opts.saleTotalMinor };
  }

  const orderId = crypto.randomUUID();
  const reference = newReference();
  const now = new Date().toISOString();
  const customerCipher = await sealCustomer(req.customer, orderId, secrets.CUSTOMER_DATA_KEY);

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO orders (id, reference, status, source, payment_method, subtotal_minor, shipping_minor,
           discount_minor, total_minor, shipping_zone, district_code, customer_cipher, phone_hash, coupon_code, customer_id, created_at, updated_at)
         VALUES (?, ?, 'pending', ?, 'cod', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        orderId, reference, source, quote.subtotalMinor, quote.shippingMinor, quote.discountMinor, quote.totalMinor,
        zone, req.customer.districtCode, customerCipher, phoneHash, coupon?.code ?? null, opts.customerId ?? null, now, now,
      ),
    db
      .prepare('INSERT INTO order_requests (key, request_hash, order_id, created_at) VALUES (?, ?, ?, ?)')
      .bind(idempotencyKey, requestHash, orderId, now),
  ];

  if (coupon) {
    // CHECK (used_count <= usage_limit) and the unique (code, customer) index
    // make the database refuse a coupon that ran out or was already used.
    stmts.push(
      db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ?').bind(coupon.code),
      db
        .prepare('INSERT INTO coupon_redemptions (order_id, coupon_code, customer_key, discount_minor, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(orderId, coupon.code, coupon.oncePerCustomer ? phoneHash : orderId, quote.discountMinor, now),
    );
  }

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

  manual.forEach((m, i) => {
    stmts.push(
      db
        .prepare(
          `INSERT INTO order_manual_lines (order_id, line_no, title, ring_size, quantity, unit_price_minor, line_total_minor)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(orderId, quote.lines.length + i + 1, m.title, m.size, m.quantity, m.unitPriceMinor, m.quantity * m.unitPriceMinor),
    );
  });

  stmts.push(
    db
      .prepare(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, created_at)
         VALUES (?, ?, NULL, 'pending', ?, ?)`,
      )
      .bind(crypto.randomUUID(), orderId, actor, now),
  );
  if (quote.lines.length) stmts.push(refreshInStock(db, quote.lines.map((l) => l.variantId)));

  // An offline sale confirmed at entry is exactly one D1 batch: one set of
  // stock movements, one status transition, and the invoice SQL trigger.
  if (opts.origin) {
    stmts.push(db.prepare(
      'INSERT INTO sales_order_origins(order_id, channel, actor) VALUES(?,?,?)',
    ).bind(orderId, opts.origin, actor));
  }
  if (opts.confirmImmediately) {
    stmts.push(
      db.prepare(
        `INSERT INTO order_events(id,order_id,from_status,to_status,actor,created_at)
         VALUES(?,?,'pending','confirmed',?,?)`,
      ).bind(crypto.randomUUID(), orderId, actor, now),
      db.prepare(
        `UPDATE orders SET status='confirmed', version=version+1, updated_at=?
         WHERE id=? AND status='pending' AND version=0`,
      ).bind(now, orderId),
    );
  }

  try {
    await db.batch(stmts);
    return { status: 'created', orderId, reference, totalMinor: quote.totalMinor };
  } catch (err) {
    // A concurrent submit with the same key may have won the race.
    const raced = await replay();
    if (raced) return raced;
    const message = String((err as Error)?.message ?? err);
    if (message.includes('price_changed')) return { status: 'price_changed' };
    if (message.includes('coupons_usage_check')) return { status: 'coupon', reason: 'used_up' };
    if (message.includes('coupon_redemptions.coupon_code')) return { status: 'coupon', reason: 'already_used' };
    if (message.includes('coupon_invalid')) return { status: 'coupon', reason: 'expired' };
    if (message.includes('variants_stock_check') || message.includes('CHECK constraint failed')) {
      const again = await quoteForCheckout(db, { lines: req.lines }, zone);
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
      `UPDATE products SET in_stock = EXISTS (SELECT 1 FROM variants v WHERE v.product_id = products.id AND v.retired = 0 AND v.stock > 0)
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
          `UPDATE products SET in_stock = EXISTS (SELECT 1 FROM variants v WHERE v.product_id = products.id AND v.retired = 0 AND v.stock > 0)
           WHERE id IN (SELECT v.product_id FROM order_lines l JOIN variants v ON v.id = l.variant_id WHERE l.order_id = ?)`,
        )
        .bind(orderId),
      // A cancelled order gives its coupon use back.
      db
        .prepare(
          `UPDATE coupons SET used_count = used_count - 1
           WHERE code = (SELECT coupon_code FROM coupon_redemptions WHERE order_id = ?) AND ${gate}`,
        )
        .bind(orderId, ...g),
      db.prepare(`DELETE FROM coupon_redemptions WHERE order_id = ? AND ${gate}`).bind(orderId, ...g),
    );
  }

  // Last: flips the status, which closes the gate for any repeat of this call.
  stmts.push(
    db
      .prepare(`UPDATE orders SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND status = ? AND version = ? RETURNING id`)
      .bind(to, now, ...g),
  );

  const results = await db.batch(stmts);
  // D1 meta.changes includes AFTER UPDATE trigger writes (invoice issuance),
  // so check the guarded UPDATE's RETURNING row instead of total changes.
  return results.at(-1)?.results?.length === 1 ? { status: 'ok' } : { status: 'stale' };
}
