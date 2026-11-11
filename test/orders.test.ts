import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CheckoutRequest } from '../src/domain/checkout';
import { createOrder, MAX_OPEN_ORDERS_PER_PHONE, transitionOrder } from '../src/server/orders';

const db = env.DB;

async function seed() {
  await db.batch([
    // Test cleanup only: production invoice/payment tables remain append-only.
    db.prepare('DROP TRIGGER IF EXISTS sales_payment_no_delete'),
    db.prepare('DROP TRIGGER IF EXISTS sales_origin_no_delete'),
    db.prepare('DROP TRIGGER IF EXISTS sales_invoices_no_delete'),
    db.prepare('DELETE FROM sales_payment_events'),
    db.prepare('DELETE FROM sales_order_origins'),
    db.prepare('DELETE FROM sales_invoices'),
    db.prepare("CREATE TRIGGER sales_payment_no_delete BEFORE DELETE ON sales_payment_events BEGIN SELECT RAISE(ABORT,'payment_event_immutable'); END"),
    db.prepare("CREATE TRIGGER sales_origin_no_delete BEFORE DELETE ON sales_order_origins BEGIN SELECT RAISE(ABORT,'sales_origin_immutable'); END"),
    db.prepare("CREATE TRIGGER sales_invoices_no_delete BEFORE DELETE ON sales_invoices BEGIN SELECT RAISE(ABORT,'sales_invoice_immutable'); END"),
    db.prepare('DELETE FROM stock_movements'),
    db.prepare('DELETE FROM order_events'),
    db.prepare('DELETE FROM order_requests'),
    db.prepare('DROP TRIGGER IF EXISTS order_lines_no_delete'),
    db.prepare('DELETE FROM order_lines'),
    db.prepare('DELETE FROM orders'),
    db.prepare('DELETE FROM variants'),
    db.prepare('DELETE FROM products'),
    db.prepare(
      `CREATE TRIGGER order_lines_no_delete BEFORE DELETE ON order_lines BEGIN SELECT RAISE(ABORT, 'order_lines_immutable'); END`,
    ),
    db.prepare(`INSERT INTO products (id, slug, title, status, in_stock) VALUES ('p1','ring','Ring','active',1)`),
    db.prepare(
      `INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES
       ('v20','p1','R-20','20',300000,2), ('v22','p1','R-22','22',300000,1)`,
    ),
  ]);
}

const stock = async (id: string) =>
  (await db.prepare('SELECT stock FROM variants WHERE id = ?').bind(id).first<{ stock: number }>())!.stock;
const orderCount = async () => (await db.prepare('SELECT COUNT(*) AS n FROM orders').first<{ n: number }>())!.n;

const request = (lines: CheckoutRequest['lines']): CheckoutRequest => ({
  customer: { name: 'Test Buyer', phone: '+8801712345678', districtCode: 'BD-13', address: 'Test address 123', note: '' },
  lines,
});
const key = (n: number) => `test-key-${String(n).padStart(8, '0')}`;

describe('createOrder', () => {
  beforeEach(seed);

  it('creates an order, prices it on the server and takes the stock', async () => {
    const r = await createOrder(db, env, request([{ variantId: 'v20', quantity: 2 }]), key(1));
    expect(r).toMatchObject({ status: 'created', totalMinor: 607000 });
    expect(await stock('v20')).toBe(0);
    const row = await db.prepare('SELECT customer_cipher AS c FROM orders').first<{ c: string }>();
    expect(row!.c).not.toContain('Test Buyer');
  });

  it('a double submit with the same key returns the same order', async () => {
    const req = request([{ variantId: 'v20', quantity: 1 }]);
    const [a, b] = await Promise.all([createOrder(db, env, req, key(2)), createOrder(db, env, req, key(2))]);
    const c = await createOrder(db, env, req, key(2));
    expect(new Set([a, b, c].map((x) => 'reference' in x && x.reference)).size).toBe(1);
    expect(await orderCount()).toBe(1);
    expect(await stock('v20')).toBe(1);
  });

  it('the same key with a different cart is rejected', async () => {
    await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(3));
    const r = await createOrder(db, env, request([{ variantId: 'v22', quantity: 1 }]), key(3));
    expect(r.status).toBe('key_conflict');
    expect(await orderCount()).toBe(1);
  });

  it('never oversells, even when two shoppers race for the last ring', async () => {
    const results = await Promise.all(
      [10, 11, 12].map((n) => createOrder(db, env, request([{ variantId: 'v22', quantity: 1 }]), key(n))),
    );
    expect(results.filter((r) => r.status === 'created')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'unavailable')).toHaveLength(2);
    expect(await stock('v22')).toBe(0);
    expect(await orderCount()).toBe(1);
  });

  it('a failed line rolls back the whole order', async () => {
    const r = await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }, { variantId: 'v22', quantity: 5 }]), key(4));
    expect(r.status).toBe('unavailable');
    expect(await stock('v20')).toBe(2);
    expect(await orderCount()).toBe(0);
  });

  it('the database refuses a line whose price no longer matches', async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO orders (id, reference, subtotal_minor, shipping_minor, total_minor, shipping_zone, district_code, customer_cipher, phone_hash)
           VALUES ('o1','RHTEST',1,0,1,'inside-dhaka','BD-13','x','y')`,
        )
        .run()
        .then(() =>
          db
            .prepare(
              `INSERT INTO order_lines (order_id, line_no, variant_id, sku, title, quantity, unit_price_minor, line_total_minor)
               VALUES ('o1',1,'v20','R-20','Ring',1,1,1)`,
            )
            .run(),
        ),
    ).rejects.toThrow(/price_changed/);
  });

  it('draft products cannot be ordered', async () => {
    await db.prepare(`UPDATE products SET status='draft'`).run();
    const r = await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(5));
    expect(r.status).toBe('unavailable');
  });
});

describe('transitionOrder', () => {
  beforeEach(seed);

  async function placed() {
    const r = await createOrder(db, env, request([{ variantId: 'v20', quantity: 2 }]), key(20));
    if (r.status !== 'created') throw new Error('setup failed');
    return r.orderId;
  }

  it('cancelling before shipment returns the stock once', async () => {
    const id = await placed();
    expect(await stock('v20')).toBe(0);
    expect(await transitionOrder(db, id, 'pending', 'cancelled', 0, 'staff')).toEqual({ status: 'ok' });
    expect(await stock('v20')).toBe(2);
    // A stale repeat (old tab, double click) changes nothing.
    expect(await transitionOrder(db, id, 'pending', 'cancelled', 0, 'staff')).toEqual({ status: 'stale' });
    expect(await stock('v20')).toBe(2);
  });

  it('follows the allowed path and rejects jumps', async () => {
    const id = await placed();
    expect(await transitionOrder(db, id, 'pending', 'shipped', 0, 'staff')).toEqual({ status: 'invalid' });
    expect(await transitionOrder(db, id, 'pending', 'confirmed', 0, 'staff')).toEqual({ status: 'ok' });
    expect(await transitionOrder(db, id, 'confirmed', 'packed', 1, 'staff')).toEqual({ status: 'ok' });
    const events = await db.prepare('SELECT COUNT(*) AS n FROM order_events WHERE order_id = ?').bind(id).first<{ n: number }>();
    expect(events!.n).toBe(3);
  });
});

describe('fake order protection', () => {
  beforeEach(async () => {
    await seed();
    await db.prepare("UPDATE variants SET stock = 50 WHERE id = 'v20'").run();
  });

  it('stops a fourth open website order from one phone number within a day', async () => {
    for (let i = 0; i < MAX_OPEN_ORDERS_PER_PHONE; i++) {
      expect((await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(200 + i))).status).toBe('created');
    }
    expect((await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(210))).status).toBe('too_many');
  });

  it('counts only unconfirmed orders, never limits staff, and still replays a retry', async () => {
    const first = await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(220));
    for (let i = 1; i < MAX_OPEN_ORDERS_PER_PHONE; i++) await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(220 + i));
    // A retry of an order that already went through is answered, not blocked.
    expect((await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(220))).status).toBe('replayed');
    // Staff entering a WhatsApp order are not limited.
    const staff = await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(230), { source: 'whatsapp', actor: 'staff@test' });
    expect(staff.status).toBe('created');
    // Once staff confirm one, the shopper can order again.
    if (first.status !== 'created') throw new Error(first.status);
    expect(await transitionOrder(db, first.orderId, 'pending', 'confirmed', 0, 'staff')).toEqual({ status: 'ok' });
    expect((await createOrder(db, env, request([{ variantId: 'v20', quantity: 1 }]), key(231))).status).toBe('created');
  });
});
