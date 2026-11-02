import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// Money is always stored as integer poisha (1 BDT = 100 minor units).

const timestamp = (name: string) =>
  text(name)
    .notNull()
    .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);

export const categories = sqliteTable(
  'categories',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    // 'stone' drives the "shop by stone" tiles; 'collection' is everything else.
    kind: text('kind', { enum: ['stone', 'collection'] }).notNull().default('collection'),
    description: text('description'),
    imageKey: text('image_key'),
    position: integer('position').notNull().default(0),
    legacyWooId: integer('legacy_woo_id').unique(),
  },
  (t) => [index('categories_kind_position_idx').on(t.kind, t.position)],
);

export const products = sqliteTable(
  'products',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    status: text('status', { enum: ['draft', 'active', 'archived'] })
      .notNull()
      .default('draft'),
    featured: integer('featured', { mode: 'boolean' }).notNull().default(false),
    // Denormalised from variants by refreshProductSummary() so listing and
    // filtering never need per-row subqueries over variants.
    minPriceMinor: integer('min_price_minor').notNull().default(0),
    maxPriceMinor: integer('max_price_minor').notNull().default(0),
    compareAtMinor: integer('compare_at_minor'),
    inStock: integer('in_stock', { mode: 'boolean' }).notNull().default(false),
    legacyWooId: integer('legacy_woo_id').unique(),
    // Rank by units sold on the old WooCommerce shop (1 = most sold). Used for
    // bestsellers until this shop has enough orders of its own.
    legacySalesRank: integer('legacy_sales_rank'),
    publishedAt: text('published_at'),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at').$onUpdate(() => new Date().toISOString()),
  },
  (t) => [
    index('products_listing_idx').on(t.status, t.publishedAt),
    index('products_price_idx').on(t.status, t.minPriceMinor),
    check('products_price_check', sql`${t.minPriceMinor} >= 0 AND ${t.maxPriceMinor} >= ${t.minPriceMinor}`),
  ],
);

export const variants = sqliteTable(
  'variants',
  {
    id: text('id').primaryKey(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    sku: text('sku').notNull().unique(),
    // Turkish ring size "14".."30", or "Free Size". Null for products without sizes.
    ringSize: text('ring_size'),
    priceMinor: integer('price_minor').notNull(),
    compareAtMinor: integer('compare_at_minor'),
    stock: integer('stock').notNull().default(0),
    position: integer('position').notNull().default(0),
    legacyWooId: integer('legacy_woo_id').unique(),
  },
  (t) => [
    index('variants_product_idx').on(t.productId, t.position),
    index('variants_size_idx').on(t.ringSize, t.productId),
    uniqueIndex('variants_product_size_unique').on(t.productId, t.ringSize),
    // The database itself refuses negative stock: an order that would
    // oversell fails its whole batch.
    check('variants_stock_check', sql`${t.stock} >= 0`),
    check('variants_price_check', sql`${t.priceMinor} >= 0`),
  ],
);

export const productCategories = sqliteTable(
  'product_categories',
  {
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    categoryId: text('category_id')
      .notNull()
      .references(() => categories.id),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.productId, t.categoryId] }),
    index('product_categories_category_idx').on(t.categoryId, t.productId),
  ],
);

export const productImages = sqliteTable(
  'product_images',
  {
    id: text('id').primaryKey(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    variantId: text('variant_id').references(() => variants.id),
    // Object key in the MEDIA R2 bucket.
    r2Key: text('r2_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    alt: text('alt').notNull().default(''),
    position: integer('position').notNull().default(0),
  },
  (t) => [index('product_images_product_idx').on(t.productId, t.position)],
);

export const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
  'returned',
] as const;

export const orders = sqliteTable(
  'orders',
  {
    id: text('id').primaryKey(),
    reference: text('reference').notNull().unique(),
    status: text('status', { enum: ORDER_STATUSES }).notNull().default('pending'),
    version: integer('version').notNull().default(0),
    source: text('source', { enum: ['website', 'whatsapp', 'messenger', 'direct'] })
      .notNull()
      .default('website'),
    paymentMethod: text('payment_method', { enum: ['cod'] }).notNull().default('cod'),
    subtotalMinor: integer('subtotal_minor').notNull(),
    shippingMinor: integer('shipping_minor').notNull(),
    discountMinor: integer('discount_minor').notNull().default(0),
    totalMinor: integer('total_minor').notNull(),
    shippingZone: text('shipping_zone').notNull(),
    districtCode: text('district_code').notNull(),
    // AES-GCM encrypted JSON {name, phone, address}. Key lives in a Worker secret.
    customerCipher: text('customer_cipher').notNull(),
    // HMAC of the normalised phone, so staff can find a customer's orders
    // without storing the number in plain text.
    phoneHash: text('phone_hash').notNull(),
    couponCode: text('coupon_code'),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [
    index('orders_status_created_idx').on(t.status, t.createdAt),
    index('orders_phone_idx').on(t.phoneHash),
    check(
      'orders_total_check',
      sql`${t.totalMinor} = ${t.subtotalMinor} + ${t.shippingMinor} - ${t.discountMinor} AND ${t.totalMinor} >= 0`,
    ),
  ],
);

export const orderLines = sqliteTable(
  'order_lines',
  {
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id),
    lineNo: integer('line_no').notNull(),
    variantId: text('variant_id')
      .notNull()
      .references(() => variants.id),
    sku: text('sku').notNull(),
    title: text('title').notNull(),
    ringSize: text('ring_size'),
    quantity: integer('quantity').notNull(),
    unitPriceMinor: integer('unit_price_minor').notNull(),
    lineTotalMinor: integer('line_total_minor').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.lineNo] }),
    index('order_lines_variant_idx').on(t.variantId),
    check('order_lines_qty_check', sql`${t.quantity} BETWEEN 1 AND 20`),
    check('order_lines_total_check', sql`${t.lineTotalMinor} = ${t.quantity} * ${t.unitPriceMinor}`),
  ],
);

// One row per checkout submission key. A retry with the same key and the same
// request returns the existing order; a different request with that key is rejected.
export const orderRequests = sqliteTable('order_requests', {
  key: text('key').primaryKey(),
  requestHash: text('request_hash').notNull(),
  orderId: text('order_id')
    .notNull()
    .references(() => orders.id),
  createdAt: timestamp('created_at'),
});

export const orderEvents = sqliteTable(
  'order_events',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    actor: text('actor').notNull(),
    note: text('note'),
    createdAt: timestamp('created_at'),
  },
  (t) => [index('order_events_order_idx').on(t.orderId, t.createdAt)],
);

export const stockMovements = sqliteTable(
  'stock_movements',
  {
    id: text('id').primaryKey(),
    variantId: text('variant_id')
      .notNull()
      .references(() => variants.id),
    delta: integer('delta').notNull(),
    reason: text('reason', { enum: ['order', 'cancel', 'adjust', 'import'] }).notNull(),
    orderId: text('order_id').references(() => orders.id),
    actor: text('actor').notNull(),
    createdAt: timestamp('created_at'),
  },
  (t) => [index('stock_movements_variant_idx').on(t.variantId, t.createdAt)],
);

export const shippingZones = sqliteTable('shipping_zones', {
  code: text('code', { enum: ['inside-dhaka', 'outside-dhaka'] }).primaryKey(),
  label: text('label').notNull(),
  feeMinor: integer('fee_minor').notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
});

// Small key/value store for shop settings set from the admin (e.g. Telegram chat).
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at'),
});

export const coupons = sqliteTable(
  'coupons',
  {
    code: text('code').primaryKey(), // stored upper case
    type: text('type', { enum: ['percent', 'fixed'] }).notNull(),
    // percent: 1..90; fixed: poisha
    value: integer('value').notNull(),
    minSubtotalMinor: integer('min_subtotal_minor').notNull().default(0),
    maxDiscountMinor: integer('max_discount_minor'),
    // Only items in this category count towards (and get) the discount.
    categoryId: text('category_id').references(() => categories.id),
    startsAt: text('starts_at'),
    endsAt: text('ends_at'),
    usageLimit: integer('usage_limit'),
    usedCount: integer('used_count').notNull().default(0),
    oncePerCustomer: integer('once_per_customer', { mode: 'boolean' }).notNull().default(false),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: timestamp('created_at'),
  },
  (t) => [
    check('coupons_value_check', sql`(${t.type} = 'percent' AND ${t.value} BETWEEN 1 AND 90) OR (${t.type} = 'fixed' AND ${t.value} > 0)`),
    // The database refuses to hand out more uses than the limit, even under races.
    check('coupons_usage_check', sql`${t.usedCount} >= 0 AND (${t.usageLimit} IS NULL OR ${t.usedCount} <= ${t.usageLimit})`),
  ],
);

export const couponRedemptions = sqliteTable(
  'coupon_redemptions',
  {
    orderId: text('order_id')
      .primaryKey()
      .references(() => orders.id),
    couponCode: text('coupon_code')
      .notNull()
      .references(() => coupons.code),
    // phone hash for once-per-customer coupons, otherwise the order id
    customerKey: text('customer_key').notNull(),
    discountMinor: integer('discount_minor').notNull(),
    createdAt: timestamp('created_at'),
  },
  (t) => [uniqueIndex('coupon_redemptions_customer_unique').on(t.couponCode, t.customerKey)],
);

// Customer reviews added by staff from real messages, with an optional photo.
export const reviews = sqliteTable(
  'reviews',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    location: text('location'),
    rating: integer('rating'),
    body: text('body').notNull(),
    productId: text('product_id').references(() => products.id),
    imageKey: text('image_key'),
    imageWidth: integer('image_width'),
    imageHeight: integer('image_height'),
    published: integer('published', { mode: 'boolean' }).notNull().default(true),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at'),
  },
  (t) => [
    index('reviews_published_idx').on(t.published, t.position, t.createdAt),
    check('reviews_rating_check', sql`${t.rating} IS NULL OR ${t.rating} BETWEEN 1 AND 5`),
  ],
);

// Customer photos for the gallery on the reviews page.
export const galleryItems = sqliteTable(
  'gallery_items',
  {
    id: text('id').primaryKey(),
    imageKey: text('image_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    caption: text('caption').notNull().default(''),
    published: integer('published', { mode: 'boolean' }).notNull().default(true),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at'),
  },
  (t) => [index('gallery_published_idx').on(t.published, t.position)],
);
