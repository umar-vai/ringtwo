import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { evaluateCoupon, normalizeCouponCode, type Coupon } from '../src/domain/coupon';
import type { CheckoutRequest } from '../src/domain/checkout';
import { createOrder, transitionOrder } from '../src/server/orders';

const base: Coupon = {
  code: 'TEST', type: 'percent', value: 10, minSubtotalMinor: 0, maxDiscountMinor: null, categoryId: null,
  startsAt: null, endsAt: null, usageLimit: null, usedCount: 0, oncePerCustomer: false, active: true,
};
const lines = [
  { lineTotalMinor: 500000, categoryIds: ['cat-onyx'] },
  { lineTotalMinor: 300000, categoryIds: ['cat-aqeeq'] },
];

describe('evaluateCoupon', () => {
  it('percent off the items, rounded down to whole Taka', () => {
    expect(evaluateCoupon({ ...base, value: 7 }, lines)).toEqual({ ok: true, discountMinor: 56000 });
  });
  it('fixed amount, never more than the eligible items', () => {
    expect(evaluateCoupon({ ...base, type: 'fixed', value: 50000 }, lines)).toEqual({ ok: true, discountMinor: 50000 });
    expect(evaluateCoupon({ ...base, type: 'fixed', value: 5000000 }, lines)).toEqual({ ok: true, discountMinor: 800000 });
  });
  it('respects the maximum discount', () => {
    expect(evaluateCoupon({ ...base, value: 50, maxDiscountMinor: 100000 }, lines)).toEqual({ ok: true, discountMinor: 100000 });
  });
  it('category coupons only count and discount that category', () => {
    expect(evaluateCoupon({ ...base, categoryId: 'cat-aqeeq' }, lines)).toEqual({ ok: true, discountMinor: 30000 });
    expect(evaluateCoupon({ ...base, categoryId: 'cat-zircon' }, lines)).toEqual({ ok: false, reason: 'no_eligible_items' });
    expect(evaluateCoupon({ ...base, categoryId: 'cat-aqeeq', minSubtotalMinor: 400000 }, lines)).toEqual({ ok: false, reason: 'min_subtotal' });
  });
  it('checks dates, status and usage', () => {
    const now = new Date('2026-11-10T00:00:00Z');
    expect(evaluateCoupon({ ...base, active: false }, lines, now)).toMatchObject({ reason: 'inactive' });
    expect(evaluateCoupon({ ...base, startsAt: '2026-11-11T00:00:00.000Z' }, lines, now)).toMatchObject({ reason: 'not_started' });
    expect(evaluateCoupon({ ...base, endsAt: '2026-11-10T00:00:00.000Z' }, lines, now)).toMatchObject({ reason: 'expired' });
    expect(evaluateCoupon({ ...base, usageLimit: 5, usedCount: 5 }, lines, now)).toMatchObject({ reason: 'used_up' });
    expect(evaluateCoupon(null, lines)).toMatchObject({ reason: 'not_found' });
  });
  it('normalises codes', () => {
    expect(normalizeCouponCode(' eid10 ')).toBe('EID10');
    expect(normalizeCouponCode('a b')).toBeNull();
    expect(normalizeCouponCode('x')).toBeNull();
  });
});

const db = env.DB;
const request = (phone: string, couponCode?: string): CheckoutRequest => ({
  customer: { name: 'Coupon Buyer', phone, districtCode: 'BD-13', address: 'Test address 123', note: '' },
  lines: [{ variantId: 'cv1', quantity: 1 }],
  ...(couponCode ? { couponCode } : {}),
});
const key = () => `coupon-test-${crypto.randomUUID()}`;
const used = async (code: string) => (await db.prepare('SELECT used_count AS n FROM coupons WHERE code = ?').bind(code).first<{ n: number }>())!.n;

describe('coupons on orders', () => {
  beforeEach(async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO products (id, slug, title, status, in_stock) VALUES ('cp1','coupon-ring','Coupon Ring','active',1)"),
      db.prepare("INSERT OR REPLACE INTO product_categories (product_id, category_id, position) VALUES ('cp1','cat-onyx',0)"),
      db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES ('cv1','cp1','CP-20','20',500000,0)"),
      db.prepare("UPDATE variants SET stock = 20 WHERE id = 'cv1'"),
    ]);
  });

  async function coupon(code: string, extra = '') {
    await db.prepare(`INSERT INTO coupons (code, type, value ${extra ? ',' + extra.split('=')[0] : ''}) VALUES (?, 'percent', 10 ${extra ? ',' + extra.split('=')[1] : ''})`).bind(code).run();
  }

  it('applies the discount and records the use', async () => {
    await coupon('TENOFF');
    const r = await createOrder(db, env, request('+8801711111111', 'TENOFF'), key());
    expect(r).toMatchObject({ status: 'created', totalMinor: 500000 - 50000 + 7000 });
    expect(await used('TENOFF')).toBe(1);
    const o = await db.prepare('SELECT discount_minor AS d, coupon_code AS c FROM orders WHERE id = ?').bind('orderId' in r ? r.orderId : '').first();
    expect(o).toEqual({ d: 50000, c: 'TENOFF' });
  });

  it('never hands out more uses than the limit, even at the same moment', async () => {
    await coupon('LASTONE', 'usage_limit=1');
    const results = await Promise.all(
      ['+8801722222221', '+8801722222222', '+8801722222223'].map((p) => createOrder(db, env, request(p, 'LASTONE'), key())),
    );
    expect(results.filter((r) => r.status === 'created')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'coupon')).toHaveLength(2);
    expect(await used('LASTONE')).toBe(1);
  });

  it('once per customer is enforced by phone number', async () => {
    await coupon('ONCE', 'once_per_customer=1');
    expect((await createOrder(db, env, request('+8801733333333', 'ONCE'), key())).status).toBe('created');
    expect(await createOrder(db, env, request('+8801733333333', 'ONCE'), key())).toEqual({ status: 'coupon', reason: 'already_used' });
    expect((await createOrder(db, env, request('+8801733333334', 'ONCE'), key())).status).toBe('created');
  });

  it('cancelling before shipment gives the use back', async () => {
    await coupon('BACK', 'usage_limit=1');
    const r = await createOrder(db, env, request('+8801744444444', 'BACK'), key());
    expect(await used('BACK')).toBe(1);
    expect(await transitionOrder(db, 'orderId' in r ? r.orderId : '', 'pending', 'cancelled', 0, 'staff')).toEqual({ status: 'ok' });
    expect(await used('BACK')).toBe(0);
    expect((await createOrder(db, env, request('+8801744444445', 'BACK'), key())).status).toBe('created');
  });

  it('a switched off coupon is refused', async () => {
    await coupon('OFF', 'active=0');
    expect(await createOrder(db, env, request('+8801755555555', 'OFF'), key())).toEqual({ status: 'coupon', reason: 'inactive' });
  });

  it('the database refuses a discount without a valid coupon', async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO orders (id, reference, subtotal_minor, shipping_minor, discount_minor, total_minor, shipping_zone, district_code, customer_cipher, phone_hash)
           VALUES ('fake', 'RHFAKE001', 500000, 0, 100000, 400000, 'inside-dhaka', 'BD-13', 'x', 'y')`,
        )
        .run(),
    ).rejects.toThrow(/discount_without_coupon/);
  });
});
