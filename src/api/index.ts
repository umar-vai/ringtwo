import { Hono } from 'hono';
import { parseCheckout } from '../domain/checkout';
import { COUPON_MESSAGES, normalizeCouponCode } from '../domain/coupon';
import { parseCartLines } from '../domain/order';
import { zoneForDistrict, isDistrictCode } from '../domain/bd';
import { availableSizes, getDb, getProductBySlug, listCategories, listProducts, SORTS, type Sort } from '../server/catalog';
import { notifyNewOrder } from '../server/notify';
import { sameOrigin } from '../server/auth';
import {
  clearCookie,
  currentCustomer,
  finishGoogleSignIn,
  googleConfigured,
  readCookie,
  safeReturnTo,
  SESSION_COOKIE,
  sessionCookie,
  signSession,
  startGoogleSignIn,
  STATE_COOKIE,
  upsertCustomer,
} from '../server/customer-auth';
import { sendOrderEmail, type MailEnv } from '../server/mail';
import { sendPurchaseToMeta, type CapiEnv } from '../server/meta-capi';
import { CAMPAIGN_CHANNELS, recordPick, type CampaignChannel } from '../server/new-year';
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
    onSale: q.sale === '1',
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
  // Also stops guessing coupon codes one after another.
  const { success } = await c.env.QUOTE_LIMITER.limit({ key: c.req.header('CF-Connecting-IP') ?? 'unknown' });
  if (!success) return c.json({ error: 'rate_limited' }, 429);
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
  const body = await c.req.json().catch(() => null);
  // A hidden field people never see; form-filling bots fill it in.
  if (typeof body?.rh_hp === 'string' && body.rh_hp.trim() !== '') return c.json({ error: 'invalid', fields: {} }, 422);
  const parsed = parseCheckout(body);
  if (!parsed.ok) return c.json({ error: 'invalid', fields: parsed.errors }, 422);

  const signedIn = await currentCustomer(c.env.DB, c.env, c.req.header('Cookie') ?? null);
  const result = await createOrder(c.env.DB, c.env, parsed.value, key, { customerId: signedIn?.id });
  switch (result.status) {
    case 'created':
      // Alert the shop (Telegram and email) in the background; checkout does not wait.
      c.executionCtx.waitUntil(notifyNewOrder(c.env as typeof c.env & MailEnv, c.env.DB, result.orderId));
      c.executionCtx.waitUntil(sendOrderEmail(c.env as MailEnv, c.env.DB, result.orderId, 'placed'));
      c.executionCtx.waitUntil(
        sendPurchaseToMeta(
          c.env as CapiEnv,
          c.env.DB,
          { orderId: result.orderId, reference: result.reference, totalMinor: result.totalMinor, customer: parsed.value.customer },
          {
            ip: c.req.header('CF-Connecting-IP') ?? null,
            userAgent: c.req.header('User-Agent') ?? null,
            cookie: c.req.header('Cookie') ?? null,
            url: c.req.header('Referer') ?? new URL('/checkout', c.req.url).href,
          },
        ),
      );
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
    case 'too_many':
      return c.json({ error: 'too_many' }, 429);
  }
});

// Notes which rings a visitor chose on the New Year page as they leave for
// WhatsApp or checkout. No personal details; names and prices come from D1.
api.post('/api/campaign/pick', async (c) => {
  if (!sameOrigin(c.req.raw)) return c.json({ error: 'forbidden' }, 403);
  const { success } = await c.env.QUOTE_LIMITER.limit({ key: 'pick:' + (c.req.header('CF-Connecting-IP') ?? 'unknown') });
  if (!success) return c.json({ error: 'rate_limited' }, 429);
  const body = await c.req.json().catch(() => null);
  const ids: unknown = body?.variantIds;
  if (!CAMPAIGN_CHANNELS.includes(body?.channel) || !Array.isArray(ids) || !ids.length || ids.length > 20 || !ids.every((i) => typeof i === 'string' && i.length <= 100)) {
    return c.json({ error: 'invalid' }, 400);
  }
  return c.json({ ok: await recordPick(c.env.DB, body.channel as CampaignChannel, ids as string[]) });
});

// Shopper sign-in with Google. Checkout works the same without it.
api.get('/api/auth/google', async (c) => {
  if (!googleConfigured(c.env)) return c.redirect('/account?error=off', 302);
  const url = new URL(c.req.url);
  const secure = url.protocol === 'https:';
  const start = await startGoogleSignIn(c.env, url.origin, safeReturnTo(c.req.query('return')), secure);
  c.header('Set-Cookie', start.cookie);
  c.header('Cache-Control', 'no-store');
  return c.redirect(start.url, 302);
});

api.get('/api/auth/google/callback', async (c) => {
  const url = new URL(c.req.url);
  const secure = url.protocol === 'https:';
  c.header('Cache-Control', 'no-store');
  c.header('Set-Cookie', clearCookie(STATE_COOKIE, secure, '/api/auth'), { append: true });
  if (!googleConfigured(c.env) || c.req.query('error')) return c.redirect('/account?error=cancelled', 302);
  const done = await finishGoogleSignIn(c.env, url.origin, c.req.query(), readCookie(c.req.header('Cookie'), STATE_COOKIE));
  if (!done.ok) return c.redirect('/account?error=failed', 302);
  const id = await upsertCustomer(c.env.DB, c.env, done.profile);
  c.header('Set-Cookie', sessionCookie(await signSession(c.env, id), secure), { append: true });
  return c.redirect(done.returnTo, 302);
});

api.post('/api/auth/logout', (c) => {
  if (!sameOrigin(c.req.raw)) return c.json({ error: 'forbidden' }, 403);
  c.header('Set-Cookie', clearCookie(SESSION_COOKIE, new URL(c.req.url).protocol === 'https:'));
  return c.redirect('/', 303);
});

// Who is signed in, for filling in checkout. Never cached.
api.get('/api/me', async (c) => {
  c.header('Cache-Control', 'no-store');
  const me = await currentCustomer(c.env.DB, c.env, c.req.header('Cookie') ?? null);
  return c.json(me ? { signedIn: true, name: me.name, email: me.email } : { signedIn: false });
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
