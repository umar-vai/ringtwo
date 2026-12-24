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
    // US ring size "US 7".."US 13", or "Free Size". Null for products without
    // sizes. Older rows may still hold a Turkish size "14".."30".
    ringSize: text('ring_size'),
    priceMinor: integer('price_minor').notNull(),
    compareAtMinor: integer('compare_at_minor'),
    stock: integer('stock').notNull().default(0),
    position: integer('position').notNull().default(0),
    legacyWooId: integer('legacy_woo_id').unique(),
    // A size no longer sold (e.g. an old Turkish size after the switch to US
    // sizes). Kept, never deleted, because past orders point at it.
    retired: integer('retired', { mode: 'boolean' }).notNull().default(false),
    // Ring weight in milligrams (6.25 g = 6250), shown on invoices. Optional.
    weightMg: integer('weight_mg'),
  },
  (t) => [
    index('variants_product_idx').on(t.productId, t.position),
    index('variants_size_idx').on(t.ringSize, t.productId),
    uniqueIndex('variants_product_size_unique').on(t.productId, t.ringSize),
    // The database itself refuses negative stock: an order that would
    // oversell fails its whole batch.
    check('variants_stock_check', sql`${t.stock} >= 0`),
    check('variants_price_check', sql`${t.priceMinor} >= 0`),
    check('variants_weight_check', sql`${t.weightMg} IS NULL OR ${t.weightMg} > 0`),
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
    // Set when the buyer was signed in with Google, so the order shows on their account page.
    customerId: text('customer_id').references(() => customers.id),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [
    index('orders_status_created_idx').on(t.status, t.createdAt),
    index('orders_created_idx').on(t.createdAt),
    index('orders_phone_idx').on(t.phoneHash),
    index('orders_customer_idx').on(t.customerId, t.createdAt),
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

// Items sold offline that are not listed on the website. Typed by staff, no
// stock. See 0015_manual_sale_lines.sql.
export const orderManualLines = sqliteTable(
  'order_manual_lines',
  {
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id),
    lineNo: integer('line_no').notNull(),
    title: text('title').notNull(),
    ringSize: text('ring_size'),
    quantity: integer('quantity').notNull(),
    unitPriceMinor: integer('unit_price_minor').notNull(),
    lineTotalMinor: integer('line_total_minor').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.lineNo] }),
    check('order_manual_lines_qty_check', sql`${t.quantity} BETWEEN 1 AND 20`),
    check('order_manual_lines_total_check', sql`${t.lineTotalMinor} = ${t.quantity} * ${t.unitPriceMinor}`),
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

// Shoppers who signed in with Google. Checkout never requires an account.
export const customers = sqliteTable('customers', {
  id: text('id').primaryKey(),
  googleSub: text('google_sub').notNull().unique(),
  email: text('email').notNull(),
  // HMAC of the lowercased email, to find their orders from the old site.
  emailHash: text('email_hash').notNull(),
  name: text('name').notNull().default(''),
  createdAt: timestamp('created_at'),
  lastLoginAt: timestamp('last_login_at'),
});

// Orders from the old WooCommerce shop, kept as read only history. They live
// apart from `orders` so they never touch today's stock, prices or coupons.
export const legacyOrders = sqliteTable(
  'legacy_orders',
  {
    wooId: integer('woo_id').primaryKey(),
    number: text('number').notNull(),
    status: text('status').notNull(),
    totalMinor: integer('total_minor').notNull(),
    shippingMinor: integer('shipping_minor').notNull().default(0),
    discountMinor: integer('discount_minor').notNull().default(0),
    paymentMethod: text('payment_method').notNull().default(''),
    districtCode: text('district_code'),
    // AES-GCM encrypted JSON {name, phone, address, email, note}, like `orders`.
    customerCipher: text('customer_cipher').notNull(),
    phoneHash: text('phone_hash'),
    emailHash: text('email_hash'),
    createdAt: text('created_at').notNull(),
    importedAt: timestamp('imported_at'),
  },
  (t) => [
    index('legacy_orders_created_idx').on(t.createdAt),
    index('legacy_orders_phone_idx').on(t.phoneHash),
    index('legacy_orders_email_idx').on(t.emailHash),
  ],
);

export const legacyOrderLines = sqliteTable(
  'legacy_order_lines',
  {
    wooId: integer('woo_id')
      .notNull()
      .references(() => legacyOrders.wooId),
    lineNo: integer('line_no').notNull(),
    // Matched by the old WooCommerce product id when that ring is in the new shop.
    productId: text('product_id').references(() => products.id),
    title: text('title').notNull(),
    ringSize: text('ring_size'),
    quantity: integer('quantity').notNull(),
    lineTotalMinor: integer('line_total_minor').notNull(),
  },
  (t) => [primaryKey({ columns: [t.wooId, t.lineNo] }), index('legacy_order_lines_product_idx').on(t.productId)],
);

// Admin users added on /admin/team. Owners live in the ADMIN_EMAILS secret.
export const staff = sqliteTable('staff', {
  email: text('email').primaryKey(),
  addedBy: text('added_by').notNull(),
  createdAt: timestamp('created_at'),
});


// Confirmed sales invoices are created by 0013_sales_invoices.sql triggers,
// not by caller-provided invoice numbers. Payment events remain separate from
// order fulfillment; a COD confirmation never marks money collected.
export const salesInvoices = sqliteTable(
  'sales_invoices',
  {
    sequence: integer('sequence').primaryKey({ autoIncrement: true }),
    orderId: text('order_id').notNull().unique().references(() => orders.id),
    source: text('source', { enum: ['website','whatsapp','messenger','direct'] }).notNull(),
    totalMinor: integer('total_minor').notNull(),
    issuedAt: timestamp('issued_at'),
  },
  (t) => [
    index('sales_invoices_issued_idx').on(t.issuedAt),
    check('sales_invoices_total_check', sql`${t.totalMinor} >= 0`),
  ],
);

export const salesOrderOrigins = sqliteTable('sales_order_origins', {
  orderId: text('order_id').primaryKey().references(() => orders.id),
  channel: text('channel', { enum: ['phone','walk_in'] }).notNull(),
  actor: text('actor').notNull(),
  createdAt: timestamp('created_at'),
});

export const salesPaymentEvents = sqliteTable(
  'sales_payment_events',
  {
    id: text('id').primaryKey(),
    operationKey: text('operation_key').notNull().unique(),
    invoiceSequence: integer('invoice_sequence').notNull().references(() => salesInvoices.sequence),
    kind: text('kind', { enum: ['collected','refunded'] }).notNull(),
    amountMinor: integer('amount_minor').notNull(),
    method: text('method', { enum: ['cash','cod','bank','mobile_wallet','other'] }).notNull(),
    actor: text('actor').notNull(),
    createdAt: timestamp('created_at'),
  },
  (t) => [
    index('sales_payments_invoice_idx').on(t.invoiceSequence),
    check('sales_payment_amount_check', sql`${t.amountMinor} > 0`),
  ],
);

// What staff typed in the invoice editor before printing. Display only: it
// never changes the order, the invoice total or payment records.
export const invoiceEdits = sqliteTable('invoice_edits', {
  invoiceSequence: integer('invoice_sequence').primaryKey().references(() => salesInvoices.sequence),
  doc: text('doc').notNull(),
  actor: text('actor').notNull(),
  updatedAt: timestamp('updated_at'),
});

// Rings a visitor chose on a campaign page when they went on to WhatsApp or
// checkout. Holds no name, phone or address; real orders live in `orders`.
export const campaignPicks = sqliteTable(
  'campaign_picks',
  {
    id: text('id').primaryKey(),
    campaign: text('campaign').notNull(),
    channel: text('channel', { enum: ['whatsapp', 'website'] }).notNull(),
    items: text('items').notNull(), // JSON: [{ title, size, priceMinor }]
    itemCount: integer('item_count').notNull(),
    totalMinor: integer('total_minor').notNull(),
    createdAt: timestamp('created_at'),
  },
  (t) => [
    index('campaign_picks_created_idx').on(t.campaign, t.createdAt),
    check('campaign_picks_channel_check', sql`${t.channel} IN ('whatsapp', 'website')`),
  ],
);
