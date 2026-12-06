import { openCustomer } from '../domain/crypto';
import { DISTRICTS, type DistrictCode } from '../domain/bd';
import type { OrderStatus } from '../domain/order';
import { isShopSize } from '../domain/sizes';
import { applyOrder } from '../lib/order';

export { parseIds } from '../lib/order';

// Admin reads and writes. Every stock change writes a stock_movements row
// with the staff email, so there is always a record of who changed what.

export type OrderSort = 'date' | 'total' | 'items' | 'district';
const ORDER_SORT: Record<OrderSort, string> = { date: 'created_at', total: 'total_minor', items: 'items', district: 'district_code' };
export type OrderFilters = {
  sort?: OrderSort;
  dir?: 'asc' | 'desc';
  /** Days in Dhaka time, YYYY-MM-DD, both included. */
  from?: string;
  to?: string;
  district?: DistrictCode;
  source?: string;
};

/** A Dhaka calendar day as the UTC timestamp where it starts. */
const dhakaDayStart = (day: string) => new Date(`${day}T00:00:00+06:00`).toISOString();
const isDay = (v: string | undefined): v is string => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)));

export async function listOrders(db: D1Database, status: OrderStatus | '' = '', page = 1, f: OrderFilters = {}, customerKey?: string) {
  const per = 30;
  const where: string[] = [];
  const binds: unknown[] = [];
  if (isDay(f.from)) {
    where.push('created_at >= ?');
    binds.push(dhakaDayStart(f.from));
  }
  if (isDay(f.to)) {
    where.push('created_at < ?');
    binds.push(new Date(Date.parse(dhakaDayStart(f.to)) + 86_400_000).toISOString());
  }
  if (f.district) {
    where.push('district_code = ?');
    binds.push(f.district);
  }
  if (f.source) {
    where.push('source = ?');
    binds.push(f.source);
  }
  const listWhere = status ? [...where, 'status = ?'] : where;
  const listBinds = status ? [...binds, status] : binds;
  const sql = (w: string[]) => (w.length ? `WHERE ${w.join(' AND ')}` : '');
  const order = `${ORDER_SORT[f.sort ?? 'date']} ${f.dir === 'asc' ? 'ASC' : 'DESC'}${f.sort && f.sort !== 'date' ? ', created_at DESC' : ''}`;
  const { results } = await db
    .prepare(
      `SELECT id, reference, status, source, total_minor AS totalMinor, district_code AS districtCode, created_at AS createdAt, items, customer_cipher AS cipher
       FROM (SELECT o.*, (SELECT SUM(quantity) FROM all_order_lines l WHERE l.order_id = o.id) AS items FROM all_orders o ${sql(listWhere)})
       ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .bind(...listBinds, per, (page - 1) * per)
    .all<{ id: string; reference: string; status: OrderStatus; source: string; totalMinor: number; districtCode: DistrictCode; createdAt: string; items: number; cipher: string }>();
  // Customer names are encrypted, so open them for this page only (30 rows at most).
  const orders = await Promise.all(
    results.map(async ({ cipher, ...o }) => {
      let customerName: string | null = null;
      try {
        customerName = (await openCustomer(cipher, o.id, customerKey)).name || null;
      } catch {
        // An unreadable row still shows its order.
      }
      return { ...o, customerName };
    }),
  );
  // Counts per status follow the other filters, so the tabs match the list.
  const counts = await db
    .prepare(`SELECT status, COUNT(*) AS n FROM all_orders ${sql(where)} GROUP BY status`)
    .bind(...binds)
    .all<{ status: OrderStatus; n: number }>();
  return { orders, per, counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])) as Record<string, number> };
}

export async function getOrder(db: D1Database, reference: string, customerKey: string | undefined) {
  const order = await db
    .prepare(
      `SELECT id, reference, status, version, source, subtotal_minor AS subtotalMinor, shipping_minor AS shippingMinor,
              discount_minor AS discountMinor, total_minor AS totalMinor, shipping_zone AS zone, district_code AS districtCode,
              customer_cipher AS cipher, coupon_code AS couponCode, created_at AS createdAt
       FROM all_orders WHERE reference = ?`,
    )
    .bind(reference)
    .first<{
      id: string; reference: string; status: OrderStatus; version: number; source: string; subtotalMinor: number;
      shippingMinor: number; discountMinor: number; totalMinor: number; zone: string; districtCode: DistrictCode;
      cipher: string; couponCode: string | null; createdAt: string;
    }>();
  if (!order) return null;
  const [lines, events] = await Promise.all([
    db
      .prepare(
        `SELECT l.line_no AS lineNo, l.sku, l.title, l.ring_size AS ringSize, l.quantity, l.unit_price_minor AS unitPriceMinor,
                l.line_total_minor AS lineTotalMinor, p.slug
         FROM all_order_lines l LEFT JOIN products p ON p.id = l.product_id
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
  return { ...rest, oldSite: order.source === 'old site', district: DISTRICTS[order.districtCode] ?? '', customer, lines: lines.results, events: events.results };
}

export type ProductSort = 'newest' | 'title' | 'price' | 'sizes' | 'stock' | 'status';
const PRODUCT_SORT: Record<ProductSort, string> = {
  newest: 'p.published_at',
  title: 'p.title COLLATE NOCASE',
  price: 'p.min_price_minor',
  sizes: 'sizes',
  stock: 'stock',
  status: 'p.status',
};

export async function listProductsAdmin(
  db: D1Database,
  opts: { q?: string; filter?: 'all' | 'no-stock' | 'draft' | 'archived'; category?: string; sort?: ProductSort; dir?: 'asc' | 'desc' } = {},
) {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (opts.q) {
    where.push('(p.title LIKE ? OR p.slug LIKE ? OR p.id IN (SELECT product_id FROM variants WHERE sku LIKE ?))');
    binds.push(`%${opts.q}%`, `%${opts.q}%`, `%${opts.q}%`);
  }
  if (opts.category) {
    where.push('p.id IN (SELECT product_id FROM product_categories WHERE category_id = ?)');
    binds.push(opts.category);
  }
  if (opts.filter === 'no-stock') where.push("p.in_stock = 0 AND p.status = 'active'");
  if (opts.filter === 'draft') where.push("p.status = 'draft'");
  if (opts.filter === 'archived') where.push("p.status = 'archived'");
  // Archived (and deleted with order history) rings have their own tab.
  if (!opts.filter || opts.filter === 'all') where.push("p.status != 'archived'");
  const { results } = await db
    .prepare(
      `SELECT p.id, p.slug, p.title, p.status, p.featured, p.min_price_minor AS minPriceMinor, p.in_stock AS inStock,
              (SELECT SUM(stock) FROM variants v WHERE v.product_id = p.id AND v.retired = 0) AS stock,
              (SELECT COUNT(*) FROM variants v WHERE v.product_id = p.id AND v.retired = 0) AS sizes,
              (SELECT r2_key FROM product_images i WHERE i.product_id = p.id ORDER BY position LIMIT 1) AS image
       FROM products p ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY ${
         opts.sort
           ? `${PRODUCT_SORT[opts.sort]} ${opts.dir === 'asc' ? 'ASC' : 'DESC'}, p.title COLLATE NOCASE`
           : "p.status = 'active' DESC, p.published_at DESC"
       } LIMIT 300`,
    )
    .bind(...binds)
    .all<{ id: string; slug: string; title: string; status: string; featured: number; minPriceMinor: number; inStock: number; stock: number; sizes: number; image: string | null }>();
  return results;
}

export async function getProductAdmin(db: D1Database, id: string) {
  const product = await db
    .prepare(
      `SELECT id, slug, title, description, status, featured, legacy_woo_id AS wooId,
              EXISTS (SELECT 1 FROM order_lines l JOIN variants v ON v.id = l.variant_id WHERE v.product_id = products.id) AS ordered
       FROM products WHERE id = ?`,
    )
    .bind(id)
    .first<{ id: string; slug: string; title: string; description: string; status: string; featured: number; wooId: number | null; ordered: number }>();
  if (!product) return null;
  const [variants, images, cats] = await Promise.all([
    db
      .prepare(
        `SELECT id, sku, ring_size AS ringSize, price_minor AS priceMinor, compare_at_minor AS compareAtMinor, stock, weight_mg AS weightMg,
                EXISTS (SELECT 1 FROM order_lines l WHERE l.variant_id = variants.id) AS ordered
         FROM variants WHERE product_id = ? AND retired = 0 ORDER BY position`,
      )
      .bind(id)
      .all<{ id: string; sku: string; ringSize: string | null; priceMinor: number; compareAtMinor: number | null; stock: number; weightMg: number | null; ordered: number }>(),
    db.prepare('SELECT id, r2_key AS key FROM product_images WHERE product_id = ? ORDER BY position').bind(id).all<{ id: string; key: string }>(),
    db.prepare('SELECT category_id AS id FROM product_categories WHERE product_id = ?').bind(id).all<{ id: string }>(),
  ]);
  return { ...product, variants: variants.results, images: images.results, categoryIds: cats.results.map((c) => c.id) };
}

/** "6.25" grams to 6250 mg. Empty is null (no weight); anything else invalid is NaN. */
export function gramsToMg(value: unknown): number | null {
  const text = String(value ?? '').trim();
  if (text === '') return null;
  if (!/^\d{1,4}(?:\.\d{1,3})?$/.test(text)) return NaN;
  const mg = Math.round(Number(text) * 1000);
  return mg > 0 ? mg : NaN;
}

/** 6250 mg to "6.25 g". */
export function formatWeight(mg: number | null | undefined): string {
  return mg ? `${Number((mg / 1000).toFixed(3))} g` : '';
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

/** Creates a draft product with no sizes yet; returns its id. */
export async function createProduct(db: D1Database, title: string, description: string, categoryIds: string[]) {
  const id = `p${Date.now().toString(36)}${crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36)}`;
  let slug = slugify(title) || id;
  const taken = await db.prepare('SELECT 1 FROM products WHERE slug = ?').bind(slug).first();
  if (taken) slug = `${slug}-${id.slice(-4)}`;
  await db.batch([
    db.prepare(`INSERT INTO products (id, slug, title, description, status) VALUES (?, ?, ?, ?, 'draft')`).bind(id, slug, title, description),
    ...categoryIds.map((c, i) => db.prepare('INSERT INTO product_categories (product_id, category_id, position) VALUES (?, ?, ?)').bind(id, c, i)),
  ]);
  return id;
}

/** A size that can be added to a product: a US size (0 to 20, whole or half), Free Size or One size. */
export function isSizeLabel(value: string): boolean {
  return isShopSize(value) || value === 'One size';
}

/**
 * Adds sizes that the product does not have yet, at the given price and stock 0.
 * A size that was retired earlier comes back instead of being added twice.
 */
export async function addSizes(db: D1Database, productId: string, sizes: string[], priceMinor: number) {
  const existing = await db
    .prepare('SELECT id, ring_size AS s, retired, MAX(position) OVER () AS maxPos FROM variants WHERE product_id = ?')
    .bind(productId)
    .all<{ id: string; s: string | null; retired: number; maxPos: number }>();
  const live = new Set(existing.results.filter((r) => !r.retired).map((r) => r.s));
  const retired = new Map(existing.results.filter((r) => r.retired).map((r) => [r.s, r.id]));
  let pos = (existing.results[0]?.maxPos ?? -1) + 1;
  const fresh = [...new Set(sizes)].filter((s) => isSizeLabel(s) && !live.has(s));
  if (!fresh.length) return 0;
  const product = await db.prepare('SELECT legacy_woo_id AS woo, id FROM products WHERE id = ?').bind(productId).first<{ woo: number | null; id: string }>();
  const prefix = `RH-${product?.woo ?? productId.slice(1).toUpperCase()}`;
  await db.batch([
    ...fresh.map((s) =>
      retired.has(s)
        ? db.prepare('UPDATE variants SET retired = 0, price_minor = ?, stock = 0, position = ? WHERE id = ?').bind(priceMinor, pos++, retired.get(s)!)
        : db
            .prepare('INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock, position) VALUES (?, ?, ?, ?, ?, 0, ?)')
            .bind(`${productId}-${crypto.randomUUID().slice(0, 8)}`, productId, `${prefix}-${s.replace(/\s+/g, '')}`, s, priceMinor, pos++),
    ),
    summary(db, productId),
  ]);
  return fresh.length;
}

/**
 * Removes a size from the product and the shop. A size nobody ever ordered is
 * deleted outright. A size on a past order is retired instead (stock 0,
 * hidden everywhere), because that order and its invoice still point at it.
 * Returns what happened, or null when the size is not on this product.
 */
export async function deleteSize(db: D1Database, productId: string, variantId: string, actor = 'admin'): Promise<'deleted' | 'retired' | null> {
  const v = await db
    .prepare('SELECT stock, EXISTS (SELECT 1 FROM order_lines WHERE variant_id = ?1) AS ordered FROM variants WHERE id = ?1 AND product_id = ?2 AND retired = 0')
    .bind(variantId, productId)
    .first<{ stock: number; ordered: number }>();
  if (!v) return null;
  if (v.ordered) {
    await db.batch([
      db.prepare('UPDATE variants SET retired = 1, stock = 0 WHERE id = ?').bind(variantId),
      ...(v.stock
        ? [
            db
              .prepare("INSERT INTO stock_movements (id, variant_id, delta, reason, actor, created_at) VALUES (?, ?, ?, 'adjust', ?, ?)")
              .bind(crypto.randomUUID(), variantId, -v.stock, actor, new Date().toISOString()),
          ]
        : []),
      summary(db, productId),
    ]);
    return 'retired';
  }
  await db.batch([
    db.prepare('UPDATE product_images SET variant_id = NULL WHERE variant_id = ?').bind(variantId),
    db.prepare('DELETE FROM stock_movements WHERE variant_id = ?').bind(variantId),
    db.prepare('DELETE FROM variants WHERE id = ? AND NOT EXISTS (SELECT 1 FROM order_lines WHERE variant_id = ?)').bind(variantId, variantId),
    summary(db, productId),
  ]);
  return 'deleted';
}

/**
 * Deletes a product. With no orders on this shop it is removed completely:
 * sizes, stock log, photos and categories. Old website order history keeps
 * the ring's name, and a review stays but is no longer linked to it.
 * A product sold on this shop cannot vanish, because its orders and invoices
 * point at its sizes: it is archived instead, every size retired, and it
 * leaves the shop and the main product list.
 * Returns the photo key bases to remove from storage when deleted.
 */
export async function deleteProduct(
  db: D1Database,
  productId: string,
  actor = 'admin',
): Promise<{ result: 'deleted'; imageKeys: string[] } | { result: 'archived' } | null> {
  const p = await db
    .prepare('SELECT EXISTS (SELECT 1 FROM order_lines l JOIN variants v ON v.id = l.variant_id WHERE v.product_id = ?1) AS ordered FROM products WHERE id = ?1')
    .bind(productId)
    .first<{ ordered: number }>();
  if (!p) return null;
  const now = new Date().toISOString();
  if (p.ordered) {
    await db.batch([
      db
        .prepare(
          `INSERT INTO stock_movements (id, variant_id, delta, reason, actor, created_at)
           SELECT lower(hex(randomblob(16))), id, -stock, 'adjust', ?, ? FROM variants WHERE product_id = ? AND retired = 0 AND stock > 0`,
        )
        .bind(actor, now, productId),
      db.prepare('UPDATE variants SET retired = 1, stock = 0 WHERE product_id = ?').bind(productId),
      db.prepare("UPDATE products SET status = 'archived', featured = 0, updated_at = ? WHERE id = ?").bind(now, productId),
      summary(db, productId),
    ]);
    return { result: 'archived' };
  }
  const { results: images } = await db.prepare('SELECT r2_key AS key FROM product_images WHERE product_id = ?').bind(productId).all<{ key: string }>();
  await db.batch([
    db.prepare('UPDATE legacy_order_lines SET product_id = NULL WHERE product_id = ?').bind(productId),
    db.prepare('UPDATE reviews SET product_id = NULL WHERE product_id = ?').bind(productId),
    db.prepare('DELETE FROM stock_movements WHERE variant_id IN (SELECT id FROM variants WHERE product_id = ?)').bind(productId),
    db.prepare('DELETE FROM product_images WHERE product_id = ?').bind(productId),
    db.prepare('DELETE FROM product_categories WHERE product_id = ?').bind(productId),
    db.prepare('DELETE FROM variants WHERE product_id = ?').bind(productId),
    db.prepare('DELETE FROM products WHERE id = ?').bind(productId),
  ]);
  // Other products may share a photo (imported data); only report unused ones.
  const keys = [...new Set(images.map((i) => i.key))];
  const still = keys.length
    ? (await db.prepare(`SELECT DISTINCT r2_key AS key FROM product_images WHERE r2_key IN (${keys.map(() => '?').join(',')})`).bind(...keys).all<{ key: string }>()).results.map((r) => r.key)
    : [];
  return { result: 'deleted', imageKeys: keys.filter((k) => !still.includes(k)) };
}

/** Retires every old Turkish size that has no stock left, on every ring. Returns how many sizes. */
export async function retireEmptyOldSizes(db: D1Database): Promise<number> {
  const { results } = await db
    .prepare("SELECT DISTINCT product_id AS id FROM variants WHERE retired = 0 AND stock = 0 AND ring_size GLOB '[0-9][0-9]'")
    .all<{ id: string }>();
  if (!results.length) return 0;
  const [res] = await db.batch([
    db.prepare("UPDATE variants SET retired = 1 WHERE retired = 0 AND stock = 0 AND ring_size GLOB '[0-9][0-9]'"),
    ...results.map((r) => summary(db, r.id)),
  ]);
  return res!.meta.changes;
}

export async function addImage(db: D1Database, productId: string, key: string, width: number, height: number, alt: string) {
  await db
    .prepare(
      `INSERT INTO product_images (id, product_id, r2_key, width, height, alt, position)
       VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT MAX(position) + 1 FROM product_images WHERE product_id = ?), 0))`,
    )
    .bind(crypto.randomUUID(), productId, key, width, height, alt, productId)
    .run();
}

/** Saves a new photo order after a drag and drop. Position 0 is the main photo. */
export async function reorderImages(db: D1Database, productId: string, wanted: string[]) {
  const { results } = await db.prepare('SELECT id FROM product_images WHERE product_id = ? ORDER BY position').bind(productId).all<{ id: string }>();
  const ids = applyOrder(results.map((r) => r.id), wanted);
  await db.batch(ids.map((id, pos) => db.prepare('UPDATE product_images SET position = ? WHERE id = ? AND product_id = ?').bind(pos, id, productId)));
}

/** Removes a photo from the product; returns its R2 key base so the files can be deleted. */
export async function deleteImage(db: D1Database, productId: string, imageId: string) {
  const row = await db.prepare('SELECT r2_key AS key FROM product_images WHERE id = ? AND product_id = ?').bind(imageId, productId).first<{ key: string }>();
  if (!row) return null;
  await db.prepare('DELETE FROM product_images WHERE id = ?').bind(imageId).run();
  const { results } = await db.prepare('SELECT id FROM product_images WHERE product_id = ? ORDER BY position').bind(productId).all<{ id: string }>();
  if (results.length) await db.batch(results.map((r, pos) => db.prepare('UPDATE product_images SET position = ? WHERE id = ?').bind(pos, r.id)));
  // Other products may share the same photo (imported data); only report it unused.
  const shared = await db.prepare('SELECT 1 FROM product_images WHERE r2_key = ?').bind(row.key).first();
  return shared ? null : row.key;
}

export const summary = (db: D1Database, productId: string) =>
  db
    .prepare(
      `UPDATE products SET
         min_price_minor = COALESCE((SELECT MIN(price_minor) FROM variants v WHERE v.product_id = products.id AND v.retired = 0), 0),
         max_price_minor = COALESCE((SELECT MAX(price_minor) FROM variants v WHERE v.product_id = products.id AND v.retired = 0), 0),
         compare_at_minor = (SELECT MIN(compare_at_minor) FROM variants v WHERE v.product_id = products.id AND v.retired = 0),
         in_stock = EXISTS (SELECT 1 FROM variants v WHERE v.product_id = products.id AND v.retired = 0 AND v.stock > 0),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(productId);

export type VariantEdit = { id: string; priceMinor: number; compareAtMinor: number | null; stock: number; weightMg?: number | null };

/**
 * Saves product fields and every size row in one batch. Stock is written as
 * a difference against what the page showed, so a sale that happened while
 * the form was open is not overwritten.
 */
export async function saveProduct(
  db: D1Database,
  staff: string,
  p: { id: string; title: string; description: string; status: string; featured: boolean; slug?: string; categoryIds?: string[] },
  variants: (VariantEdit & { stockShown: number })[],
) {
  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare('UPDATE products SET title = ?, description = ?, status = ?, featured = ?, published_at = COALESCE(published_at, ?) WHERE id = ?')
      .bind(p.title, p.description, p.status, p.featured ? 1 : 0, p.status === 'active' ? now : null, p.id),
  ];
  if (p.slug) stmts.push(db.prepare('UPDATE products SET slug = ? WHERE id = ?').bind(p.slug, p.id));
  if (p.categoryIds) {
    stmts.push(db.prepare('DELETE FROM product_categories WHERE product_id = ?').bind(p.id));
    p.categoryIds.forEach((c, i) =>
      stmts.push(db.prepare('INSERT INTO product_categories (product_id, category_id, position) VALUES (?, ?, ?)').bind(p.id, c, i)),
    );
  }
  for (const v of variants) {
    stmts.push(
      db
        .prepare('UPDATE variants SET price_minor = ?, compare_at_minor = ?, weight_mg = ? WHERE id = ? AND product_id = ?')
        .bind(v.priceMinor, v.compareAtMinor, v.weightMg ?? null, v.id, p.id),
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

export type CategoryRow = { id: string; slug: string; name: string; kind: 'stone' | 'collection'; description: string | null; position: number; products: number };

export async function listCategoriesAdmin(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT c.id, c.slug, c.name, c.kind, c.description, c.position,
                (SELECT COUNT(*) FROM product_categories pc WHERE pc.category_id = c.id) AS products
         FROM categories c ORDER BY c.kind DESC, c.position`,
      )
      .all<CategoryRow>()
  ).results;
}

/** Saves a new category order after a drag and drop (positions 10, 20, 30 ...). */
export async function reorderCategories(db: D1Database, wanted: string[]) {
  const { results } = await db.prepare('SELECT id FROM categories ORDER BY kind DESC, position').all<{ id: string }>();
  const ids = applyOrder(results.map((r) => r.id), wanted);
  await db.batch(ids.map((id, i) => db.prepare('UPDATE categories SET position = ? WHERE id = ?').bind((i + 1) * 10, id)));
}

export async function saveCategory(
  db: D1Database,
  c: { id?: string; slug: string; name: string; kind: 'stone' | 'collection'; description: string; position: number },
) {
  if (c.id) {
    await db
      .prepare('UPDATE categories SET slug = ?, name = ?, kind = ?, description = ?, position = ? WHERE id = ?')
      .bind(c.slug, c.name, c.kind, c.description || null, c.position, c.id)
      .run();
  } else {
    await db
      .prepare('INSERT INTO categories (id, slug, name, kind, description, position) VALUES (?, ?, ?, ?, ?, COALESCE((SELECT MAX(position) + 10 FROM categories), 10))')
      .bind(`cat-${c.slug}`, c.slug, c.name, c.kind, c.description || null)
      .run();
  }
}

/** Deletes a category that has no products. */
export async function deleteCategory(db: D1Database, id: string) {
  const res = await db
    .prepare('DELETE FROM categories WHERE id = ? AND NOT EXISTS (SELECT 1 FROM product_categories WHERE category_id = ?)')
    .bind(id, id)
    .run();
  return res.meta.changes === 1;
}

/** Finds orders by reference, or by phone number through its HMAC. */
export async function findOrders(db: D1Database, query: string, phoneHash: string | null) {
  // Old site order numbers can be typed as "1234", "#1234" or "WC1234".
  const ref = query.trim().toUpperCase().replace(/^#/, '').replace(/^(\d+)$/, 'WC$1');
  const { results } = await db
    .prepare(
      `SELECT reference, status, total_minor AS totalMinor, created_at AS createdAt FROM all_orders
       WHERE reference = ? OR (? IS NOT NULL AND phone_hash = ?) ORDER BY created_at DESC LIMIT 50`,
    )
    .bind(ref, phoneHash, phoneHash)
    .all<{ reference: string; status: string; totalMinor: number; createdAt: string }>();
  return results;
}

/** Sizes in stock for the manual order form, searchable by title or SKU. */
export async function searchSellable(db: D1Database, q: string) {
  if (q.trim().length < 2) return [];
  const like = `%${q.trim()}%`;
  return (
    await db
      .prepare(
        `SELECT v.id, v.sku, v.ring_size AS ringSize, v.price_minor AS priceMinor, v.stock, p.title
         FROM variants v JOIN products p ON p.id = v.product_id
         WHERE p.status = 'active' AND v.retired = 0 AND v.stock > 0 AND (p.title LIKE ? OR v.sku LIKE ?)
         ORDER BY p.title, v.position LIMIT 40`,
      )
      .bind(like, like)
      .all<{ id: string; sku: string; ringSize: string | null; priceMinor: number; stock: number; title: string }>()
  ).results;
}

export type CouponRow = {
  code: string;
  type: 'percent' | 'fixed';
  value: number;
  minSubtotalMinor: number;
  maxDiscountMinor: number | null;
  categoryId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  usedCount: number;
  oncePerCustomer: number;
  active: number;
};

export async function listCoupons(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT code, type, value, min_subtotal_minor AS minSubtotalMinor, max_discount_minor AS maxDiscountMinor,
                category_id AS categoryId, starts_at AS startsAt, ends_at AS endsAt, usage_limit AS usageLimit,
                used_count AS usedCount, once_per_customer AS oncePerCustomer, active
         FROM coupons ORDER BY active DESC, created_at DESC`,
      )
      .all<CouponRow>()
  ).results;
}

/** Creates or updates a coupon. used_count is never written here. */
export async function saveCoupon(db: D1Database, c: Omit<CouponRow, 'usedCount'>, isNew: boolean) {
  const values = [
    c.type, c.value, c.minSubtotalMinor, c.maxDiscountMinor, c.categoryId, c.startsAt, c.endsAt,
    c.usageLimit, c.oncePerCustomer, c.active,
  ];
  if (isNew) {
    await db
      .prepare(
        `INSERT INTO coupons (type, value, min_subtotal_minor, max_discount_minor, category_id, starts_at, ends_at,
           usage_limit, once_per_customer, active, code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(...values, c.code)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE coupons SET type = ?, value = ?, min_subtotal_minor = ?, max_discount_minor = ?, category_id = ?,
           starts_at = ?, ends_at = ?, usage_limit = ?, once_per_customer = ?, active = ? WHERE code = ?`,
      )
      .bind(...values, c.code)
      .run();
  }
}
