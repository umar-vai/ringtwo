import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { CheckoutRequest } from '../src/domain/checkout';
import { customers, dashboard, growth, monthBounds, rangeForDates, rangeForDays } from '../src/server/dashboard';
import { createOrder, transitionOrder } from '../src/server/orders';
import { DEFAULT_ANNOUNCEMENTS, getAnalytics, getAnnouncements, saveAnalyticsField, saveAnnouncements } from '../src/server/site-settings';

import { datePresets, lastDay, shiftMonth, previousPeriod } from '../src/domain/admin-period';
import { metricReport } from '../src/server/dashboard-report';

const db = env.DB;

describe('date ranges and growth', () => {
  it('uses whole Dhaka days', () => {
    // 2 Nov 2026, 20:00 UTC is already 3 Nov in Dhaka.
    const r = rangeForDays(7, new Date('2026-11-02T20:00:00Z'));
    expect(r.days.at(-1)).toBe('2026-11-03');
    expect(r.days).toHaveLength(7);
    expect(r.current.to).toBe('2026-11-03T18:00:00.000Z');
    expect(r.previous.to).toBe(r.current.from);
  });

  it('picks a month or a from/to range of Dhaka days', () => {
    const now = new Date('2026-11-21T05:00:00Z');
    const oct = monthBounds('2026-10')!;
    expect(oct).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    const r = rangeForDates(oct.from, oct.to, now)!;
    expect(r.days).toHaveLength(31);
    expect(r.current.from).toBe('2026-09-30T18:00:00.000Z');
    expect(r.current.to).toBe('2026-10-31T18:00:00.000Z');
    expect(r.previous.to).toBe(r.current.from);
    expect(r.previousDays).toHaveLength(31);
    expect(monthBounds('2026-02')!.to).toBe('2026-02-28');
    expect(monthBounds('2026-13')).toBeNull();
    // Reversed days are swapped, the end is capped at today, junk and future ranges are rejected.
    expect(rangeForDates('2026-10-10', '2026-10-05', now)!.from).toBe('2026-10-05');
    expect(rangeForDates('2026-11-01', '2026-12-31', now)!.to).toBe('2026-11-21');
    expect(rangeForDates('2026-12-01', '2026-12-31', now)).toBeNull();
    expect(rangeForDates('nope', '2026-10-01', now)).toBeNull();
  });

  it('builds date presets at month and year boundaries', () => {
    const presets=datePresets('2026-01-01');
    expect(presets.find(p=>p.label==='Yesterday')).toMatchObject({from:'2025-12-31',to:'2025-12-31'});
    expect(presets.find(p=>p.label==='Last month')).toMatchObject({from:'2025-12-01',to:'2025-12-31'});
    expect(shiftMonth('2026-01',-1)).toBe('2025-12');
    expect(lastDay('2028-02')).toBe('2028-02-29');
    expect(rangeForDates('2026-02-30','2026-03-01',new Date('2026-03-02'))).toBeNull();
  });

  it('growth handles zero and decimals', () => {
    expect(growth(150, 100)).toBe(50);
    expect(growth(0, 0)).toBe(0);
    expect(growth(5, 0)).toBeNull();
    expect(growth(1, 3)).toBe(-66.7);
  });
});

describe('dashboard numbers', () => {
  it('counts booked sales, delivered cash, cancellations and repeat customers', async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO products (id, slug, title, status, in_stock) VALUES ('dp1','dash-ring','Dash Ring','active',1)"),
      db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES ('dv1','dp1','DS-22','22',300000,50)"),
    ]);
    const before = await dashboard(db, 7);
    const order = async (phone: string, qty = 1) => {
      const req: CheckoutRequest = {
        customer: { name: `Buyer ${phone.slice(-2)}`, phone, districtCode: 'BD-13', address: 'Test address 123', note: '' },
        lines: [{ variantId: 'dv1', quantity: qty }],
      };
      const r = await createOrder(db, env, req, `dash-${crypto.randomUUID()}`);
      if (r.status !== 'created') throw new Error('setup');
      return r.orderId;
    };
    const a = await order('+8801700000001', 2); // delivered
    await order('+8801700000001'); // same customer again, pending
    const c = await order('+8801700000002'); // cancelled
    await transitionOrder(db, a, 'pending', 'confirmed', 0, 't');
    await transitionOrder(db, a, 'confirmed', 'packed', 1, 't');
    await transitionOrder(db, a, 'packed', 'shipped', 2, 't');
    await transitionOrder(db, a, 'shipped', 'delivered', 3, 't');
    await transitionOrder(db, c, 'pending', 'cancelled', 0, 't');

    const after = await dashboard(db, 7);
    const diff = (k: keyof typeof after.now) => after.now[k] - before.now[k];
    expect(diff('orders')).toBe(3);
    expect(diff('booked')).toBe(2);
    expect(diff('cancelled')).toBe(1);
    expect(diff('revenue')).toBe(2 * 300000 + 7000 + 300000 + 7000);
    expect(diff('delivered')).toBe(607000);
    expect(diff('items')).toBe(3);
    expect(after.series.reduce((n, p) => n + p.orders, 0) - before.series.reduce((n, p) => n + p.orders, 0)).toBe(3);
    expect(after.topProducts.find((p) => p.title === 'Dash Ring')?.qty).toBeGreaterThanOrEqual(3);
    // Today strip, order-time heatmap and the comparison series line up.
    expect(after.today.orders - before.today.orders).toBe(3);
    expect(after.today.sales - before.today.sales).toBe(diff('revenue'));
    const cells = (x: typeof after) => x.heatmap.flat().reduce((n, v) => n + v, 0);
    expect(cells(after) - cells(before)).toBe(3);
    expect(after.previousSeries).toHaveLength(after.series.length);
    expect(after.oldest.pending).toBeTruthy();
    // Confirming made an invoice with no money recorded yet.
    expect(after.money.invoiced - before.money.invoiced).toBe(607000);
    expect(after.money.collected - before.money.collected).toBe(0);

    const period = rangeForDays(7);
    const sales = await metricReport(db,'sales',period);
    expect(sales.kind).toBe('orders');
    expect(sales.count).toBe(after.now.booked);
    if(sales.kind==='orders') {
      expect(sales.total).toBe(after.now.revenue);
      expect(sales.rows.every(r=>!['cancelled','returned'].includes(r.status))).toBe(true);
    }
    const delivered=await metricReport(db,'delivered',period);
    expect(delivered.count).toBe(after.now.deliveredOrders);
    if(delivered.kind==='orders') expect(delivered.total).toBe(after.now.delivered);
    const cancelled=await metricReport(db,'cancelled',period);
    expect(cancelled.count).toBe(after.now.cancelled);
    const placed=await metricReport(db,'orders',period);
    expect(placed.count).toBe(after.now.orders);
    const groups=await metricReport(db,'customers',period);
    expect(groups.count).toBe(after.now.customers);
    const cash=await metricReport(db,'cash',period);
    expect(cash.kind).toBe('cash');
    if(cash.kind==='cash') expect(cash.current).toEqual(after.money);
    const list = await customers(db, env.CUSTOMER_DATA_KEY, { sort: 'orders' });
    const repeat = list.find((x) => x.phone === '01700000001')!;
    expect(repeat).toMatchObject({ name: 'Buyer 01', booked: 2, district: 'Dhaka' });
    expect(list.find((x) => x.phone === '01700000002')).toMatchObject({ booked: 0, cancelled: 1, spent: 0 });
  });
});

describe('analytics settings', () => {
  it('accepts real IDs and pulls the code out of a pasted Search Console tag', async () => {
    expect(await saveAnalyticsField(db, 'ga4_id', 'g-abc123xyz9')).toBe(true);
    expect(await saveAnalyticsField(db, 'gsc_verification', '<meta name="google-site-verification" content="AbC_123-xyz987654" />')).toBe(true);
    expect(await saveAnalyticsField(db, 'clarity_id', 'AbCd1234Ef')).toBe(true);
    expect(await getAnalytics(db)).toEqual({ ga4_id: 'G-ABC123XYZ9', gsc_verification: 'AbC_123-xyz987654', clarity_id: 'abcd1234ef' });
  });

  it('refuses anything that could inject code', async () => {
    expect(await saveAnalyticsField(db, 'ga4_id', 'G-1"><script>alert(1)</script>')).toBe(false);
    expect(await saveAnalyticsField(db, 'clarity_id', "abc');alert(1)//")).toBe(false);
    expect(await saveAnalyticsField(db, 'gsc_verification', 'x" onload="alert(1)')).toBe(false);
    expect(await saveAnalyticsField(db, 'meta_pixel_id', "1254726996127012');alert(1)//")).toBe(false);
  });

  it('accepts a Meta Pixel ID', async () => {
    expect(await saveAnalyticsField(db, 'meta_pixel_id', ' 1254726996127012 ')).toBe(true);
    expect((await getAnalytics(db)).meta_pixel_id).toBe('1254726996127012');
  });

  it('an empty box turns a tool off', async () => {
    expect(await saveAnalyticsField(db, 'clarity_id', '')).toBe(true);
    expect((await getAnalytics(db)).clarity_id).toBeUndefined();
  });
});

describe('top banner messages', () => {
  it('shows the default messages until the owner saves some', async () => {
    expect(await getAnnouncements(db)).toEqual(DEFAULT_ANNOUNCEMENTS);
  });

  it('saves one message per line and drops empty lines', async () => {
    expect(await saveAnnouncements(db, '  Eid sale 20% off \r\n\n ফ্রি ডেলিভারি  ')).toBeNull();
    expect(await getAnnouncements(db)).toEqual(['Eid sale 20% off', 'ফ্রি ডেলিভারি']);
  });

  it('does not display the retired size exchange promise from saved announcements', async () => {
    expect(await saveAnnouncements(db, 'Cash on Delivery\n৭ দিনের মধ্যে সাইজ এক্সচেঞ্জ\n7 day size exchange')).toBeNull();
    expect(await getAnnouncements(db)).toEqual(['Cash on Delivery']);
    expect(DEFAULT_ANNOUNCEMENTS).not.toContain('৭ দিনের মধ্যে সাইজ এক্সচেঞ্জ');
  });

  it('refuses too many or too long messages', async () => {
    expect(await saveAnnouncements(db, Array.from({ length: 9 }, (_, i) => `m${i}`).join('\n'))).toMatch(/Up to 8/);
    expect(await saveAnnouncements(db, 'x'.repeat(121))).toMatch(/120/);
  });

  it('an empty box hides the banner', async () => {
    expect(await saveAnnouncements(db, '  \n ')).toBeNull();
    expect(await getAnnouncements(db)).toEqual([]);
  });
});


describe('Meta date range additions', () => {
  it('selects the full previous calendar year including leap day', () => {
    expect(datePresets('2025-01-01').find(p => p.label === 'Last year')).toEqual({label:'Last year', from:'2024-01-01', to:'2024-12-31'});
  });
  it('compares equally long inclusive periods across month and year boundaries', () => {
    expect(previousPeriod('2026-11-01', '2026-11-30')).toEqual({from:'2026-10-02', to:'2026-10-31'});
    expect(previousPeriod('2026-01-01', '2026-01-01')).toEqual({from:'2025-12-31', to:'2025-12-31'});
    expect(previousPeriod('2024-03-01', '2024-03-01')).toEqual({from:'2024-02-29', to:'2024-02-29'});
  });
});
