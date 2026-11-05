import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Customer } from '../src/domain/checkout';
import { createOrder } from '../src/server/orders';
import { GRAPH_VERSION, purchaseEvent, sendPurchaseToMeta } from '../src/server/meta-capi';
import { saveAnalyticsField, saveMetaTestCode } from '../src/server/site-settings';

const db = env.DB;
const customer: Customer = { name: 'Rahim Uddin', phone: '+8801712345678', districtCode: 'BD-13', address: 'House 1, Road 2', note: '', email: 'Rahim@Example.com' };
const req = { ip: '203.0.113.9', userAgent: 'TestBrowser/1.0', cookie: 'a=1; _fbp=fb.1.123.456; _fbc=fb.1.123.abc', url: 'https://ringhutbd.com/checkout' };
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

describe('the Purchase event', () => {
  it('uses the order number as event id and hashes every contact detail', async () => {
    const e = await purchaseEvent({ reference: 'RH1234567', totalMinor: 457000, lines: [{ variantId: 'v20', quantity: 2, unitPriceMinor: 225000 }], customer }, req, 1_800_000_000_000);
    expect(e.event_name).toBe('Purchase');
    expect(e.event_id).toBe('RH1234567');
    expect(e.event_time).toBe(1_800_000_000);
    expect(e.custom_data).toMatchObject({ currency: 'BDT', value: 4570, order_id: 'RH1234567', content_ids: ['v20'], num_items: 2 });
    expect(e.custom_data.contents).toEqual([{ id: 'v20', quantity: 2, item_price: 2250 }]);
    expect(e.user_data).toMatchObject({
      ph: [await sha('8801712345678')],
      em: [await sha('rahim@example.com')],
      fn: [await sha('rahim')],
      ct: [await sha('dhaka')],
      country: [await sha('bd')],
      client_ip_address: '203.0.113.9',
      fbp: 'fb.1.123.456',
      fbc: 'fb.1.123.abc',
    });
    // Nothing readable about the customer leaves the server.
    const text = JSON.stringify(e);
    for (const secret of ['Rahim', '01712345678', 'example.com', 'House 1']) expect(text).not.toContain(secret);
  });
});

describe('sending to Meta', () => {
  beforeAll(async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO products (id, slug, title, status, in_stock) VALUES ('p-capi', 'capi-ring', 'CAPI Ring', 'active', 1)"),
      db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES ('v-capi', 'p-capi', 'SKU-CAPI', 'US 10', 225000, 50)"),
    ]);
  });
  const order = async () => {
    // A new number each time: one number may only have a few open orders.
    const buyer = { ...customer, phone: `+88017${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` };
    const r = await createOrder(db, env, { customer: buyer, lines: [{ variantId: 'v-capi', quantity: 1 }] }, `capi-test-${crypto.randomUUID().slice(0, 8)}`);
    if (r.status !== 'created') throw new Error(r.status);
    return { orderId: r.orderId, reference: r.reference, totalMinor: r.totalMinor, customer: buyer };
  };
  const fake = () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response('{"events_received":1}', { status: 200 });
    }) as unknown as typeof fetch;
    return { calls, fetcher };
  };

  it('stays off without a token or a Pixel ID', async () => {
    const { calls, fetcher } = fake();
    expect(await sendPurchaseToMeta({ ENVIRONMENT: 'production' }, db, await order(), req, fetcher)).toBe('off');
    expect(calls).toHaveLength(0);
  });

  it('on a test site, sends only with a test event code', async () => {
    await saveAnalyticsField(db, 'meta_pixel_id', '1254726996127012');
    await saveMetaTestCode(db, '');
    const { calls, fetcher } = fake();
    expect(await sendPurchaseToMeta({ ENVIRONMENT: 'staging', META_CAPI_TOKEN: 'tok' }, db, await order(), req, fetcher)).toBe('off');
    expect(await saveMetaTestCode(db, ' test4821 ')).toBe(true);
    expect(await sendPurchaseToMeta({ ENVIRONMENT: 'staging', META_CAPI_TOKEN: 'tok' }, db, await order(), req, fetcher)).toBe('sent');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://graph.facebook.com/${GRAPH_VERSION}/1254726996127012/events`);
    expect(calls[0]!.body.test_event_code).toBe('TEST4821');
    // The token travels in the body, not the URL.
    expect(calls[0]!.url).not.toContain('tok');
    expect(calls[0]!.body.access_token).toBe('tok');
  });

  it('on the live shop sends real events, with prices from the database', async () => {
    await saveAnalyticsField(db, 'meta_pixel_id', '1254726996127012');
    await saveMetaTestCode(db, '');
    const { calls, fetcher } = fake();
    const o = await order();
    expect(await sendPurchaseToMeta({ ENVIRONMENT: 'production', META_CAPI_TOKEN: 'tok' }, db, o, req, fetcher)).toBe('sent');
    const event = (calls[0]!.body.data as { event_id: string; custom_data: { content_ids: string[] } }[])[0]!;
    expect(event.event_id).toBe(o.reference);
    expect(event.custom_data.content_ids).toEqual(['v-capi']);
    expect(calls[0]!.body.test_event_code).toBeUndefined();
  });

  it('reports a refusal without throwing', async () => {
    await saveAnalyticsField(db, 'meta_pixel_id', '1254726996127012');
    const refuse = (async () => new Response('{"error":{"message":"Invalid token"}}', { status: 400 })) as unknown as typeof fetch;
    expect(await sendPurchaseToMeta({ ENVIRONMENT: 'production', META_CAPI_TOKEN: 'bad' }, db, await order(), req, refuse)).toBe('failed');
  });

  it('accepts only real looking test codes', async () => {
    expect(await saveMetaTestCode(db, 'TEST12345')).toBe(true);
    expect(await saveMetaTestCode(db, 'x"><script>')).toBe(false);
    expect(await saveMetaTestCode(db, '')).toBe(true);
  });
});
