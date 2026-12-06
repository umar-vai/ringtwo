import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createOrder } from '../src/server/orders';
import { findOrders, getOrder, listOrders } from '../src/server/admin';
import { customers } from '../src/server/dashboard';
import { importLegacyOrders } from '../src/server/legacy-import';
import { openCustomer } from '../src/domain/crypto';
import {
  accountOrders,
  currentCustomer,
  emailHash,
  finishGoogleSignIn,
  readSession,
  safeReturnTo,
  SESSION_COOKIE,
  signSession,
  startGoogleSignIn,
  STATE_COOKIE,
  upsertCustomer,
} from '../src/server/customer-auth';

const db = env.DB;
// Test-only values.
const auth = {
  GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  CUSTOMER_SESSION_SECRET: 'test-only-session-secret',
  PHONE_HASH_SECRET: 'test-only-phone-hash-secret',
};

describe('customer session cookie', () => {
  it('round trips and rejects tampering or expiry', async () => {
    const now = Date.UTC(2026, 10, 2);
    const value = await signSession(auth, 'c_1', now);
    expect(await readSession(auth, value, now)).toBe('c_1');
    expect(await readSession(auth, value.replace('c_1', 'c_2'), now)).toBeNull();
    expect(await readSession({ ...auth, CUSTOMER_SESSION_SECRET: 'another-test-session-secret' }, value, now)).toBeNull();
    expect(await readSession(auth, value, now + 31 * 86400_000)).toBeNull();
    expect(await readSession(auth, undefined, now)).toBeNull();
  });

  it('only returns to paths on this site', () => {
    expect(safeReturnTo('/checkout')).toBe('/checkout');
    expect(safeReturnTo('//evil.example')).toBe('/account');
    expect(safeReturnTo('https://evil.example')).toBe('/account');
    expect(safeReturnTo(null)).toBe('/account');
  });
});

describe('Google sign-in', () => {
  const fakeGoogle = (profile: Record<string, unknown>) =>
    (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'at' });
      if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json(profile);
      return new Response('no', { status: 404 });
    }) as typeof fetch;

  it('accepts a verified email when the state matches', async () => {
    const start = await startGoogleSignIn(auth, 'https://shop.test', '/checkout', true);
    const cookie = start.cookie.split(';')[0]!.slice(STATE_COOKIE.length + 1);
    const state = new URL(start.url).searchParams.get('state')!;
    const done = await finishGoogleSignIn(auth, 'https://shop.test', { code: 'c', state }, cookie, fakeGoogle({ sub: 'g1', email: 'A@Example.com', email_verified: true, name: 'Abdullah' }));
    expect(done).toEqual({ ok: true, profile: { sub: 'g1', email: 'a@example.com', name: 'Abdullah' }, returnTo: '/checkout' });
  });

  it('refuses a wrong state or an unverified email', async () => {
    const start = await startGoogleSignIn(auth, 'https://shop.test', '/account', true);
    const cookie = start.cookie.split(';')[0]!.slice(STATE_COOKIE.length + 1);
    const state = new URL(start.url).searchParams.get('state')!;
    const google = fakeGoogle({ sub: 'g1', email: 'a@example.com', email_verified: false });
    expect((await finishGoogleSignIn(auth, 'https://shop.test', { code: 'c', state: 'forged' }, cookie, google)).ok).toBe(false);
    expect(await finishGoogleSignIn(auth, 'https://shop.test', { code: 'c', state }, cookie, google)).toEqual({ ok: false, reason: 'email' });
  });
});

describe('customer accounts', () => {
  beforeEach(async () => {
    await db.batch([
      db.prepare('DELETE FROM order_events'),
      db.prepare('DELETE FROM order_requests'),
      db.prepare('DROP TRIGGER IF EXISTS order_lines_no_delete'),
      db.prepare('DELETE FROM order_lines'),
      db.prepare('DELETE FROM stock_movements'),
      db.prepare('DELETE FROM orders'),
      db.prepare(`CREATE TRIGGER order_lines_no_delete BEFORE DELETE ON order_lines BEGIN SELECT RAISE(ABORT, 'order_lines_immutable'); END`),
      db.prepare('DELETE FROM legacy_order_lines'),
      db.prepare('DELETE FROM legacy_orders'),
      db.prepare('DELETE FROM customers'),
      db.prepare('DELETE FROM variants'),
      db.prepare('DELETE FROM products'),
      db.prepare(`INSERT INTO products (id, slug, title, status, in_stock) VALUES ('p1','ring','Ring','active',1)`),
      db.prepare(`INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES ('v20','p1','R-20','20',300000,3)`),
    ]);
  });

  it('keeps one customer per Google account and lists new and old-site orders', async () => {
    const id = await upsertCustomer(db, auth, { sub: 'g1', email: 'a@example.com', name: 'A' });
    expect(await upsertCustomer(db, auth, { sub: 'g1', email: 'a@example.com', name: 'A B' })).toBe(id);

    const cookie = `${SESSION_COOKIE}=${await signSession(auth, id)}`;
    const me = (await currentCustomer(db, auth, cookie))!;
    expect(me.name).toBe('A B');

    const order = await createOrder(
      db,
      env,
      { customer: { name: 'A', phone: '+8801712345678', districtCode: 'BD-13', address: 'Test address 123', note: '' }, lines: [{ variantId: 'v20', quantity: 1 }] },
      'test-key-account01',
      { customerId: id },
    );
    expect(order.status).toBe('created');
    await db.batch([
      db
        .prepare(`INSERT INTO legacy_orders (woo_id, number, status, total_minor, customer_cipher, email_hash, created_at) VALUES (9, '9', 'completed', 500000, 'x', ?, '2025-01-01T00:00:00Z')`)
        .bind(await emailHash(auth, 'A@example.com')),
      db.prepare(`INSERT INTO legacy_order_lines (woo_id, line_no, title, ring_size, quantity, line_total_minor) VALUES (9, 1, 'Old ring', '21', 1, 500000)`),
    ]);

    const list = await accountOrders(db, me);
    expect(list.map((o) => [o.oldSite, o.items])).toEqual([
      [false, 'Ring · Size 20'],
      [true, 'Old ring · Size 21'],
    ]);
  });
});

describe('old order import', () => {
  it('encrypts customers, links rings by old product id and never duplicates', async () => {
    await db.batch([
      db.prepare('DELETE FROM legacy_order_lines'),
      db.prepare('DELETE FROM legacy_orders'),
      db.prepare(`UPDATE products SET legacy_woo_id = 555 WHERE id = 'p1'`),
    ]);
    const order = {
      id: 901,
      number: '901',
      status: 'completed',
      total: '3270.00',
      shipping_total: '70.00',
      date_created_gmt: '2025-03-01T10:00:00',
      billing: { first_name: 'Sample', last_name: 'Buyer', phone: '01812345678', email: 'Buyer@Example.com', state: 'BD-13', address_1: 'Road 1' },
      line_items: [{ product_id: 555, name: 'Old ring', quantity: 1, total: '3200.00', meta_data: [{ key: 'pa_size', display_value: '21' }] }],
    };
    expect(await importLegacyOrders(db, env, [order, { id: 902, status: 'checkout-draft' }])).toEqual({ imported: 1, skipped: 1 });
    await importLegacyOrders(db, env, [order]);
    const row = await db.prepare('SELECT * FROM legacy_orders').first<Record<string, string | number>>();
    expect(row).toMatchObject({ woo_id: 901, total_minor: 327000, shipping_minor: 7000, district_code: 'BD-13', created_at: '2025-03-01T10:00:00Z' });
    expect(row!.email_hash).toBe(await emailHash(env, 'buyer@example.com'));
    expect((await openCustomer(String(row!.customer_cipher), 'legacy:901', env.CUSTOMER_DATA_KEY)).phone).toBe('+8801812345678');
    const lines = await db.prepare('SELECT product_id, ring_size FROM legacy_order_lines').all();
    expect(lines.results).toEqual([{ product_id: 'p1', ring_size: '21' }]);

    // Old orders show up with this shop's orders, read through the same views.
    const list = await listOrders(db, 'delivered');
    expect(list.orders.map((o) => [o.reference, o.source, o.items])).toEqual([['WC901', 'old site', 1]]);
    const named = await listOrders(db, 'delivered', 1, {}, env.CUSTOMER_DATA_KEY);
    expect(named.orders[0]).toMatchObject({ customerName: 'Sample Buyer' });
    expect(named.orders[0]).not.toHaveProperty('cipher');
    expect(list.orders[0]!.customerName).toBeNull();
    const detail = (await getOrder(db, 'WC901', env.CUSTOMER_DATA_KEY))!;
    expect(detail).toMatchObject({ oldSite: true, subtotalMinor: 320000, totalMinor: 327000 });
    expect(detail.customer?.name).toBe('Sample Buyer');
    expect(detail.lines[0]).toMatchObject({ title: 'Old ring', slug: 'ring', unitPriceMinor: 320000 });
    expect((await findOrders(db, '#901', null)).map((o) => o.reference)).toEqual(['WC901']);
    const people = await customers(db, env.CUSTOMER_DATA_KEY);
    expect(people.find((c) => c.lastReference === 'WC901')).toMatchObject({ name: 'Sample Buyer', booked: 1, spent: 327000 });
  });
});
