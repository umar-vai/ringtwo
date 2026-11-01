import { openCustomer } from '../domain/crypto';
import { DISTRICTS, type DistrictCode } from '../domain/bd';
import type { OrderStatus } from '../domain/order';

// Admin reads and writes. Every stock change writes a stock_movements row
// with the staff email, so there is always a record of who changed what.

export async function listOrders(db: D1Database, status: OrderStatus | '' = '', page = 1) {
  const per = 30;
  const where = status ? 'WHERE status = ?' : '';
  const binds = status ? [status] : [];
  const { results } = await db
    .prepare(
      `SELECT id, reference, status, total_minor AS totalMinor, district_code AS districtCode, created_at AS createdAt,
              (SELECT SUM(quantity) FROM order_lines l WHERE l.order_id = orders.id) AS items
       FROM orders ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, per, (page - 1) * per)
    .all<{ id: string; reference: string; status: OrderStatus; totalMinor: number; districtCode: DistrictCode; createdAt: string; items: number }>();
  const counts = await db
    .prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status')
    .all<{ status: OrderStatus; n: number }>();
  return { orders: results, counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])) as Record<string, number> };
}

export async function getOrder(db: D1Database, reference: string, customerKey: string | undefined) {
  const order = await db
    .prepare(
      `SELECT id, reference, status, version, source, subtotal_minor AS subtotalMinor, shipping_minor AS shippingMinor,
              discount_minor AS discountMinor, total_minor AS totalMinor, shipping_zone AS zone, district_code AS districtCode,
              customer_cipher AS cipher, created_at AS createdAt
       FROM orders WHERE reference = ?`,
    )
    .bind(reference)
    .first<{
      id: string; reference: string; status: OrderStatus; version: number; source: string; subtotalMinor: number;
      shippingMinor: number; discountMinor: number; totalMinor: number; zone: string; districtCode: DistrictCode;
      cipher: string; createdAt: string;
    }>();
  if (!order) return null;
  const [lines, events] = await Promise.all([
    db
      .prepare(
        `SELECT l.line_no AS lineNo, l.sku, l.title, l.ring_size AS ringSize, l.quantity, l.unit_price_minor AS unitPriceMinor,
                l.line_total_minor AS lineTotalMinor, p.slug
         FROM order_lines l LEFT JOIN variants v ON v.id = l.variant_id LEFT JOIN products p ON p.id = v.product_id
         WHERE l.order_id = ? ORDER BY l.line_no`,
      )
      .bind(order.id)
      .all<{ lineNo: number; sku: string; title: string; ringSize: string | null; quantity: number; unitPriceMinor: number; lineTotalMinor: number; slug: string | null }>(),
    db
      .prepare('SELECT from_status AS fromStatus, to_status AS toStatus, actor, note, created_at AS createdAt FROM order_events WHERE order_id = ? ORDER BY created_at')
      .bind(order.id)
      .all<{ fromStatus: string | null; toStatus: string; actor: string; note: string | null; createdAt: string }>(),
  ]);
  let customer = null;
  try {
    customer = await openCustomer(order.cipher, order.id, customerKey);
  } catch {
    // Shown as "cannot decrypt" rather than failing the whole page.
  }
  const { cipher: _, ...rest } = order;
  return { ...rest, district: DISTRICTS[order.districtCode], customer, lines: lines.results, events: events.results };
}

export async function listProductsAdmin(db: D1Database, opts: { q?: string; filter?: 'all' | 'no-stock' | 'draft' } = {}) {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (opts.q) {
    where.push('(p.title LIKE ? OR p.slug LIKE ?)');
    binds.push(`%${opts.q}%`, `%${opts.q}%`);
  }
  if (opts.filter === 'no-stock') where.push("p.in_stock = 0 AND p.status = 'active'");
  if (opts.filter === 'draft') where.push("p.status = 'draft'");
  const { results } = await db
    .prepare(
      `SELECT p.id, p.slug, p.title, p.status, p.featured, p.min_price_minor AS minPriceMinor, p.in_stock AS inStock,
              (SELECT SUM(stock) FROM variants v WHERE v.product_id = p.id) AS stock,
              (SELECT COUNT(*) FROM variants v WHERE v.product_id = p.id) AS sizes,
              (SELECT r2_key FROM product_images i WHERE i.product_id = p.id ORDER BY position LIMIT 1) AS image
       FROM products p ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY p.status = 'active' DESC, p.published_at DESC LIMIT 300`,
    )
    .bind(...binds)
    .all<{ id: string; slug: string; title: string; status: string; featured: number; minPriceMinor: number; inStock: number; stock: number; sizes: number; image: string | null }>();
  return results;
}

export async function getProductAdmin(db: D1Database, id: string) {
  const product = await db
    .prepare('SELECT id, slug, title, description, status, featured, legacy_woo_id AS wooId FROM products WHERE id = ?')
    .bind(id)
    .first<{ id: string; slug: string; title: string; description: string; status: string; featured: number; wooId: number | null }>();
  if (!product) return null;
  const [variants, images] = await Promise.all([
    db
      .prepare('SELECT id, sku, ring_size AS ringSize, price_minor AS priceMinor, compare_at_minor AS compareAtMinor, stock FROM variants WHERE product_id = ? ORDER BY position')
      .bind(id)
      .all<{ id: string; sku: string; ringSize: string | null; priceMinor: number; compareAtMinor: number | null; stock: number }>(),
    db.prepare('SELECT r2_key AS key FROM product_images WHERE product_id = ? ORDER BY position').bind(id).all<{ key: string }>(),
  ]);
  return { ...product, variants: variants.results, images: images.results };
}

const summary = (db: D1Database, productId: string) =>
  db
    .prepare(
      `UPDATE products SET
         min_price_minor = COALESCE((SELECT MIN(price_minor) FROM variants v WHERE v.product_id = products.id), 0),
         max_price_minor = COALESCE((SELECT MAX(price_minor) FROM variants v WHERE v.product_id = products.id), 0),
         compare_at_minor = (SELECT MIN(compare_at_minor) FROM variants v WHERE v.product_id = products.id),
         in_stock = EXISTS (SELECT 1 FROM variants v WHERE v.product_id = products.id AND v.stock > 0),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(productId);

export type VariantEdit = { id: string; priceMinor: number; compareAtMinor: number | null; stock: number };

/**
 * Saves product fields and every size row in one batch. Stock is written as
 * a difference against what the page showed, so a sale that happened while
 * the form was open is not overwritten.
 */
export async function saveProduct(
  db: D1Database,
  staff: string,
  p: { id: string; title: string; description: string; status: string; featured: boolean },
  variants: (VariantEdit & { stockShown: number })[],
) {
  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare('UPDATE products SET title = ?, description = ?, status = ?, featured = ?, published_at = COALESCE(published_at, ?) WHERE id = ?')
      .bind(p.title, p.description, p.status, p.featured ? 1 : 0, p.status === 'active' ? now : null, p.id),
  ];
  for (const v of variants) {
    stmts.push(
      db
        .prepare('UPDATE variants SET price_minor = ?, compare_at_minor = ? WHERE id = ? AND product_id = ?')
        .bind(v.priceMinor, v.compareAtMinor, v.id, p.id),
    );
    const delta = v.stock - v.stockShown;
    if (delta !== 0) {
      stmts.push(
        db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ? AND product_id = ?').bind(delta, v.id, p.id),
        db
          .prepare(`INSERT INTO stock_movements (id, variant_id, delta, reason, actor, created_at) VALUES (?, ?, ?, 'adjust', ?, ?)`)
          .bind(crypto.randomUUID(), v.id, delta, staff, now),
      );
    }
  }
  stmts.push(summary(db, p.id));
  await db.batch(stmts);
}

export async function shippingZones(db: D1Database) {
  return (
    await db.prepare('SELECT code, label, fee_minor AS feeMinor, active FROM shipping_zones ORDER BY code').all<{ code: string; label: string; feeMinor: number; active: number }>()
  ).results;
}

export async function setShippingFee(db: D1Database, code: string, feeMinor: number) {
  await db.prepare('UPDATE shipping_zones SET fee_minor = ? WHERE code = ?').bind(feeMinor, code).run();
}
