import { and, asc, desc, eq, gte, inArray, like, lte, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as s from '../db/schema';
import { sizeRank } from '../domain/sizes';

export type Db = ReturnType<typeof drizzle<typeof s>>;
export const getDb = (d1: D1Database): Db => drizzle(d1, { schema: s });

export const SORTS = ['new', 'popular', 'price-asc', 'price-desc'] as const;
export type Sort = (typeof SORTS)[number];

export type ProductFilters = {
  q?: string; // title search
  category?: string; // category slug
  size?: string;
  minMinor?: number;
  maxMinor?: number;
  inStockOnly?: boolean;
  featured?: boolean;
  /** Only rings with a crossed-out old price. */
  onSale?: boolean;
  sort?: Sort;
  page?: number;
  perPage?: number;
};

export type CardVariant = { id: string; ringSize: string | null; priceMinor: number; inStock: boolean };
export type CardImage = { key: string; width: number; height: number; alt: string };
export type ProductCard = {
  id: string;
  slug: string;
  title: string;
  minPriceMinor: number;
  maxPriceMinor: number;
  compareAtMinor: number | null;
  inStock: boolean;
  images: CardImage[]; // up to six, shown one after another on the card
  variants: CardVariant[]; // for the size picker on the card
};

const cardColumns = {
  id: s.products.id,
  slug: s.products.slug,
  title: s.products.title,
  minPriceMinor: s.products.minPriceMinor,
  maxPriceMinor: s.products.maxPriceMinor,
  compareAtMinor: s.products.compareAtMinor,
  inStock: s.products.inStock,
};

/**
 * One listing page costs four small indexed queries regardless of catalogue
 * size: the page of products, then images, variants and the total, each
 * limited to the products on this page.
 */
export async function listProducts(db: Db, f: ProductFilters = {}): Promise<{ items: ProductCard[]; total: number }> {
  const perPage = Math.min(Math.max(f.perPage ?? 24, 1), 48);
  const page = Math.max(f.page ?? 1, 1);
  // Owner's choice (2 Nov 2026), like the old site: rings with no stock in any
  // size are left out of lists and search. Their own page still opens from
  // old links and shows "Sold out".
  const where: SQL[] = [eq(s.products.status, 'active'), eq(s.products.inStock, true)];

  if (f.q) {
    // Catalogue is a few hundred rows; a LIKE scan is fine and responses are cached.
    where.push(like(s.products.title, '%' + f.q.replace(/[%_\\]/g, '') + '%'));
  }
  if (f.category) {
    where.push(
      inArray(
        s.products.id,
        db
          .select({ id: s.productCategories.productId })
          .from(s.productCategories)
          .innerJoin(s.categories, eq(s.categories.id, s.productCategories.categoryId))
          .where(eq(s.categories.slug, f.category)),
      ),
    );
  }
  if (f.size) {
    // Every ring made in this size; whether it is in stock decides the order.
    where.push(
      inArray(s.products.id, db.select({ id: s.variants.productId }).from(s.variants).where(eq(s.variants.ringSize, f.size))),
    );
  }
  if (f.minMinor !== undefined) where.push(gte(s.products.minPriceMinor, f.minMinor));
  if (f.maxMinor !== undefined) where.push(lte(s.products.minPriceMinor, f.maxMinor));
  if (f.inStockOnly) {
    where.push(
      f.size
        ? sql`EXISTS (SELECT 1 FROM variants sv WHERE sv.product_id = ${s.products.id} AND sv.ring_size = ${f.size} AND sv.stock > 0)`
        : eq(s.products.inStock, true),
    );
  }
  if (f.featured) where.push(eq(s.products.featured, true));
  if (f.onSale) where.push(sql`${s.products.compareAtMinor} > ${s.products.minPriceMinor}`);

  // Rings you can buy right now come first, then the chosen sort.
  const available = f.size
    ? desc(sql`EXISTS (SELECT 1 FROM variants sv WHERE sv.product_id = ${s.products.id} AND sv.ring_size = ${f.size} AND sv.stock > 0)`)
    : desc(s.products.inStock);
  const order = [
    available,
    ...(f.sort === 'price-asc'
      ? [asc(s.products.minPriceMinor)]
      : f.sort === 'price-desc'
        ? [desc(s.products.minPriceMinor)]
        : f.sort === 'popular'
          ? // Best sellers on the old shop first; unranked rings after them.
            [asc(sql`${s.products.legacySalesRank} IS NULL`), asc(s.products.legacySalesRank), desc(s.products.publishedAt)]
          : [desc(s.products.publishedAt)]),
  ];

  const filter = and(...where);
  const [rows, [count]] = await Promise.all([
    db
      .select(cardColumns)
      .from(s.products)
      .where(filter)
      .orderBy(...order, asc(s.products.id))
      .limit(perPage)
      .offset((page - 1) * perPage),
    db.select({ n: sql<number>`count(*)` }).from(s.products).where(filter),
  ]);

  return { items: await withCardDetails(db, rows), total: count?.n ?? 0 };
}

async function withCardDetails(
  db: Db,
  rows: Omit<ProductCard, 'images' | 'variants'>[],
): Promise<ProductCard[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [images, variants] = await Promise.all([
    db
      .select({
        productId: s.productImages.productId,
        key: s.productImages.r2Key,
        width: s.productImages.width,
        height: s.productImages.height,
        alt: s.productImages.alt,
      })
      .from(s.productImages)
      .where(and(inArray(s.productImages.productId, ids), lte(s.productImages.position, 1)))
      .orderBy(asc(s.productImages.position)),
    db
      .select({
        productId: s.variants.productId,
        id: s.variants.id,
        ringSize: s.variants.ringSize,
        priceMinor: s.variants.priceMinor,
        stock: s.variants.stock,
      })
      .from(s.variants)
      .where(and(inArray(s.variants.productId, ids), eq(s.variants.retired, false)))
      .orderBy(asc(s.variants.position)),
  ]);
  return rows.map((r) => ({
    ...r,
    images: images.filter((i) => i.productId === r.id).slice(0, 6).map(({ productId: _, ...i }) => i),
    variants: variants
      .filter((v) => v.productId === r.id)
      .map((v) => ({ id: v.id, ringSize: v.ringSize, priceMinor: v.priceMinor, inStock: v.stock > 0 })),
  }));
}

export async function getProductBySlug(db: Db, slug: string) {
  const product = await db.query.products.findFirst({
    where: and(eq(s.products.slug, slug), eq(s.products.status, 'active')),
  });
  if (!product) return null;
  const [images, variants, cats] = await Promise.all([
    db.select().from(s.productImages).where(eq(s.productImages.productId, product.id)).orderBy(asc(s.productImages.position)),
    db
      .select()
      .from(s.variants)
      .where(and(eq(s.variants.productId, product.id), eq(s.variants.retired, false)))
      .orderBy(asc(s.variants.position)),
    db
      .select({ slug: s.categories.slug, name: s.categories.name })
      .from(s.productCategories)
      .innerJoin(s.categories, eq(s.categories.id, s.productCategories.categoryId))
      .where(eq(s.productCategories.productId, product.id))
      .orderBy(asc(s.productCategories.position)),
  ]);
  return {
    ...product,
    images,
    categories: cats,
    variants: variants.map(({ stock, ...v }) => ({ ...v, inStock: stock > 0 })),
  };
}

/**
 * Bestsellers from real orders in the last 90 days. With too few orders to
 * rank (before launch), falls back to products marked featured, and says so,
 * so the page never claims sales that did not happen.
 */
const RECENT_ORDERS_FOR_RANKING = 3000;

export async function bestsellers(db: Db, limit = 8): Promise<{ items: ProductCard[]; fromOrders: boolean }> {
  const since = new Date(Date.now() - 90 * 86400000).toISOString();
  // Reads only the newest RECENT_ORDERS_FOR_RANKING orders (orders_created_idx),
  // then walks their lines by primary key, so the cost stays flat however many
  // orders the shop has. CROSS JOIN pins the join order: left alone, SQLite
  // starts from products and scans every order line ever sold.
  const { results } = await db.$client
    .prepare(
      `WITH recent AS MATERIALIZED (
         SELECT id, status FROM orders WHERE created_at >= ? ORDER BY created_at DESC LIMIT ?
       )
       SELECT v.product_id AS id, SUM(ol.quantity) AS sold
       FROM recent r
       CROSS JOIN order_lines ol ON ol.order_id = r.id
       CROSS JOIN variants v ON v.id = ol.variant_id
       CROSS JOIN products p ON p.id = v.product_id
       WHERE r.status NOT IN ('cancelled', 'returned') AND p.status = 'active'
       GROUP BY v.product_id ORDER BY sold DESC LIMIT ?`,
    )
    .bind(since, RECENT_ORDERS_FOR_RANKING, limit)
    .all<{ id: string; sold: number }>();
  const ranked = results;
  if (ranked.length >= 4) {
    const rows = await db
      .select(cardColumns)
      .from(s.products)
      .where(inArray(s.products.id, ranked.map((r) => r.id)));
    const order = new Map(ranked.map((r, i) => [r.id, i]));
    rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    return { items: await withCardDetails(db, rows), fromOrders: true };
  }
  const { items } = await listProducts(db, { featured: true, perPage: limit });
  return { items, fromOrders: false };
}

/**
 * Five lists for the homepage spotlights, each from real data:
 * - bestsellers: this shop's orders once there are enough, otherwise the
 *   units-sold ranking carried over from the WooCommerce shop;
 * - onSale: rings with a sale price, biggest discount first;
 * - finest: the most expensive rings.
 * Only rings you can buy right now.
 */
export async function spotlights(db: Db, limit = 5) {
  const inStock = and(eq(s.products.status, 'active'), eq(s.products.inStock, true));
  const own = await bestsellers(db, limit);
  const [legacy, onSale, finest] = await Promise.all([
    own.fromOrders
      ? Promise.resolve([])
      : db.select(cardColumns).from(s.products).where(and(inStock, sql`${s.products.legacySalesRank} IS NOT NULL`)).orderBy(asc(s.products.legacySalesRank)).limit(limit),
    db
      .select(cardColumns)
      .from(s.products)
      .where(and(inStock, sql`${s.products.compareAtMinor} > ${s.products.minPriceMinor}`))
      .orderBy(desc(sql`(${s.products.compareAtMinor} - ${s.products.minPriceMinor}) * 1.0 / ${s.products.compareAtMinor}`), asc(s.products.id))
      .limit(limit),
    db.select(cardColumns).from(s.products).where(inStock).orderBy(desc(s.products.minPriceMinor), asc(s.products.id)).limit(limit),
  ]);
  return {
    bestsellers: own.fromOrders ? own.items : await withCardDetails(db, legacy),
    onSale: await withCardDetails(db, onSale),
    finest: await withCardDetails(db, finest),
  };
}

/** Stone categories with one real product photo each, for the homepage tiles. */
export async function stoneTiles(db: Db) {
  const stones = await listCategories(db, 'stone');
  return Promise.all(
    stones.map(async (c) => {
      if (c.imageKey) return { ...c, image: { key: c.imageKey, width: 800, height: 1000 } };
      const [img] = await db
        .select({ key: s.productImages.r2Key, width: s.productImages.width, height: s.productImages.height })
        .from(s.productImages)
        .innerJoin(s.productCategories, eq(s.productCategories.productId, s.productImages.productId))
        .innerJoin(s.products, eq(s.products.id, s.productImages.productId))
        .where(and(eq(s.productCategories.categoryId, c.id), eq(s.products.status, 'active'), eq(s.products.inStock, true), eq(s.productImages.position, 0)))
        .orderBy(desc(s.products.featured), desc(s.products.publishedAt))
        .limit(1);
      return { ...c, image: img ?? null };
    }),
  );
}

export async function listCategories(db: Db, kind?: 'stone' | 'collection') {
  return db
    .select()
    .from(s.categories)
    .where(kind ? eq(s.categories.kind, kind) : undefined)
    .orderBy(asc(s.categories.position));
}

/** Every size offered by a ring shown in the shop, for the size filter. */
export async function availableSizes(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ size: s.variants.ringSize })
    .from(s.variants)
    .innerJoin(s.products, eq(s.products.id, s.variants.productId))
    .where(
      and(
        eq(s.products.status, 'active'),
        eq(s.products.inStock, true),
        eq(s.variants.retired, false),
        sql`${s.variants.ringSize} IS NOT NULL`,
      ),
    );
  return rows.map((r) => r.size!).sort((a, b) => sizeRank(a) - sizeRank(b));
}
