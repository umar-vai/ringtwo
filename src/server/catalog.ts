import { and, asc, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as s from '../db/schema';

export type Db = ReturnType<typeof drizzle<typeof s>>;
export const getDb = (d1: D1Database): Db => drizzle(d1, { schema: s });

export const SORTS = ['new', 'price-asc', 'price-desc'] as const;
export type Sort = (typeof SORTS)[number];

export type ProductFilters = {
  category?: string; // category slug
  size?: string;
  minMinor?: number;
  maxMinor?: number;
  inStockOnly?: boolean;
  featured?: boolean;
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
  images: CardImage[]; // first two, for the hover swap
  variants: CardVariant[]; // for the size picker on the card
};

/**
 * One listing page costs four small indexed queries regardless of catalogue
 * size: the page of products, then images, variants and the total, each
 * limited to the products on this page.
 */
export async function listProducts(db: Db, f: ProductFilters = {}): Promise<{ items: ProductCard[]; total: number }> {
  const perPage = Math.min(Math.max(f.perPage ?? 24, 1), 48);
  const page = Math.max(f.page ?? 1, 1);
  const where: SQL[] = [eq(s.products.status, 'active')];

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
    where.push(
      inArray(
        s.products.id,
        db
          .select({ id: s.variants.productId })
          .from(s.variants)
          .where(and(eq(s.variants.ringSize, f.size), sql`${s.variants.stock} > 0`)),
      ),
    );
  }
  if (f.minMinor !== undefined) where.push(gte(s.products.minPriceMinor, f.minMinor));
  if (f.maxMinor !== undefined) where.push(lte(s.products.minPriceMinor, f.maxMinor));
  if (f.inStockOnly) where.push(eq(s.products.inStock, true));
  if (f.featured) where.push(eq(s.products.featured, true));

  const order =
    f.sort === 'price-asc'
      ? [asc(s.products.minPriceMinor)]
      : f.sort === 'price-desc'
        ? [desc(s.products.minPriceMinor)]
        : [desc(s.products.publishedAt)];

  const filter = and(...where);
  const [rows, [count]] = await Promise.all([
    db
      .select({
        id: s.products.id,
        slug: s.products.slug,
        title: s.products.title,
        minPriceMinor: s.products.minPriceMinor,
        maxPriceMinor: s.products.maxPriceMinor,
        compareAtMinor: s.products.compareAtMinor,
        inStock: s.products.inStock,
      })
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
      .where(inArray(s.variants.productId, ids))
      .orderBy(asc(s.variants.position)),
  ]);
  return rows.map((r) => ({
    ...r,
    images: images.filter((i) => i.productId === r.id).slice(0, 2).map(({ productId: _, ...i }) => i),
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
    db.select().from(s.variants).where(eq(s.variants.productId, product.id)).orderBy(asc(s.variants.position)),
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

export async function listCategories(db: Db, kind?: 'stone' | 'collection') {
  return db
    .select()
    .from(s.categories)
    .where(kind ? eq(s.categories.kind, kind) : undefined)
    .orderBy(asc(s.categories.position));
}

/** Sizes that currently have stock somewhere, for the shop size filter. */
export async function availableSizes(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ size: s.variants.ringSize })
    .from(s.variants)
    .innerJoin(s.products, eq(s.products.id, s.variants.productId))
    .where(and(eq(s.products.status, 'active'), sql`${s.variants.stock} > 0`, sql`${s.variants.ringSize} IS NOT NULL`));
  return rows
    .map((r) => r.size!)
    .sort((a, b) => (Number(a) || 99) - (Number(b) || 99));
}
