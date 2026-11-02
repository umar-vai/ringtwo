import { Hono } from 'hono';
import { parseCheckout } from '../domain/checkout';
import { COUPON_MESSAGES, normalizeCouponCode } from '../domain/coupon';
import { parseCartLines } from '../domain/order';
import { zoneForDistrict, isDistrictCode } from '../domain/bd';
import { availableSizes, getDb, getProductBySlug, listCategories, listProducts, SORTS, type Sort } from '../server/catalog';
import { notifyNewOrder } from '../server/notify';
import { sendOrderEmail, type MailEnv } from '../server/mail';
import { createOrder, isIdempotencyKey, quoteForCheckout } from '../server/orders';

export const api = new Hono<{ Bindings: Env }>();

const intParam = (v: string | undefined) => (v && /^\d{1,9}$/.test(v) ? Number(v) : undefined);

api.get('/api/health', (c) => c.json({ ok: true }));

api.get('/api/categories', async (c) => {
  c.header('Cache-Control', 'public, max-age=60, s-maxage=300');
  return c.json(await listCategories(getDb(c.env.DB)));
});

api.get('/api/products', async (c) => {
  const q = c.req.query();
  const sort = SORTS.includes(q.sort as Sort) ? (q.sort as Sort) : 'new';
  const result = await listProducts(getDb(c.env.DB), {
    q: q.q?.trim().slice(0, 60) || undefined,
    perPage: intParam(q.per),
    category: q.category?.slice(0, 80),
    size: q.size?.slice(0, 20),
    // Filters arrive in Taka; the database works in poisha.
    minMinor: intParam(q.min) !== undefined ? intParam(q.min)! * 100 : undefined,
    maxMinor: intParam(q.max) !== undefined ? intParam(q.max)! * 100 : undefined,
    inStockOnly: q.instock === '1',
    sort,
    page: intParam(q.page),
  });
  c.header('Cache-Control', 'public, max-age=30, s-maxage=120');
  return c.json(result);
});

api.get('/api/sizes', async (c) => {
  c.header('Cache-Control', 'public, max-age=60, s-maxage=300');
  return c.json(await availableSizes(getDb(c.env.DB)));
});

api.get('/api/products/:slug', async (c) => {
  const product = await getProductBySlug(getDb(c.env.DB), c.req.param('slug'));
  if (!product) return c.json({ error: 'not_found' }, 404);
  c.header('Cache-Control', 'public, max-age=30, s-maxage=120');
  return c.json(product);
});

// Prices a cart on the server. The browser only ever sends ids and quantities.
api.post('/api/cart/quote', async (c) => {
  const body = await c.req.json().catch(() => null);
  let lines;
  try {
    lines = parseCartLines(body?.lines);
  } catch {
    return c.json({ error: 'invalid_cart' }, 400);
  }
  const zone = isDistrictCode(body?.districtCode) ? zoneForDistrict(body.districtCode) : 'inside-dhaka';
  const couponCode = body?.couponCode ? normalizeCouponCode(body.couponCode) : undefined;
  if (couponCode === null) return c.json({ couponError: COUPON_MESSAGES.not_found }, 200);
  const result = await quoteForCheckout(c.env.DB, { lines, couponCode }, zone);
  if (!result.shipping) return c.json({ error: 'shipping_unavailable' }, 503);
  if (!result.ok) return c.json({ problems: result.problems });
  if ('couponProblem' in result && result.couponProblem) {
    return c.json({ quote: result.quote, couponError: COUPON_MESSAGES[result.couponProblem] });
  }
  return c.json({ quote: result.quote, coupon: 'coupon' in result ? result.coupon?.code : undefined });
});

api.post('/api/orders', async (c) => {
  const key = c.req.header('Idempotency-Key');
  if (!isIdempotencyKey(key)) return c.json({ error: 'missing_idempotency_key' }, 400);
  // Slows down scripted fake orders. Retries of the same order still replay.
  const ip = c.req.header('CF-Connecting-IP') ?? 'unknown';
  const { success } = await c.env.ORDER_LIMITER.limit({ key: ip });
  if (!success) return c.json({ error: 'rate_limited' }, 429);
  const parsed = parseCheckout(await c.req.json().catch(() => null));
  if (!parsed.ok) return c.json({ error: 'invalid', fields: parsed.errors }, 422);

  const result = await createOrder(c.env.DB, c.env, parsed.value, key);
  switch (result.status) {
    case 'created':
      // Alert the shop in the background; checkout does not wait for Telegram.
      c.executionCtx.waitUntil(notifyNewOrder(c.env, c.env.DB, result.orderId));
      c.executionCtx.waitUntil(sendOrderEmail(c.env as MailEnv, c.env.DB, result.orderId, 'placed'));
      return c.json({ reference: result.reference, totalMinor: result.totalMinor }, 201);
    case 'replayed':
      return c.json({ reference: result.reference, totalMinor: result.totalMinor }, 200);
    case 'unavailable':
      return c.json({ error: 'unavailable', problems: result.problems }, 409);
    case 'price_changed':
      return c.json({ error: 'price_changed' }, 409);
    case 'key_conflict':
      return c.json({ error: 'key_conflict' }, 409);
    case 'shipping_unavailable':
      return c.json({ error: 'shipping_unavailable' }, 503);
    case 'coupon':
      return c.json({ error: 'coupon', message: COUPON_MESSAGES[result.reason] }, 409);
  }
});

// Product photos from R2. Keys are content-addressed, so they cache forever.
api.get('/img/*', async (c) => {
  const key = decodeURIComponent(c.req.path.slice('/img/'.length));
  if (!/^[A-Za-z0-9/_.-]{1,200}$/.test(key) || key.includes('..')) return c.notFound();
  const object = await c.env.MEDIA.get(key);
  if (!object) return c.notFound();
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('ETag', object.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(object.body, { headers });
});

api.onError((err, c) => {
  console.error(err);
  return c.json({ error: 'server_error' }, 500);
});
