import type { Customer } from '../domain/checkout';
import { DISTRICTS } from '../domain/bd';
import { getAnalytics, getSetting } from './site-settings';

// Meta Conversions API: the server tells Meta about each order directly, so
// ads still learn from sales when a shopper's browser blocks the Pixel. The
// browser Pixel sends the same Purchase with the order number as its event
// id, and Meta keeps only one of the two.
//
// Contact details leave this server only as SHA-256 hashes, never in plain
// text. Needs the Pixel ID (admin Settings) and the META_CAPI_TOKEN secret.
// Away from the live shop it only sends with a test event code, so test
// orders never count as real sales.

export const GRAPH_VERSION = 'v25.0';

export type CapiEnv = { META_CAPI_TOKEN?: string; ENVIRONMENT?: string };
export type CapiRequest = { ip: string | null; userAgent: string | null; cookie: string | null; url: string };
export type CapiLine = { variantId: string; quantity: number; unitPriceMinor: number };

const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

const cookieValue = (header: string | null, name: string) =>
  (header ?? '')
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${name}=`))
    ?.slice(name.length + 1) || undefined;

/** The Purchase event as Meta expects it. Pure apart from hashing, so it can be tested. */
export async function purchaseEvent(
  order: { reference: string; totalMinor: number; lines: CapiLine[]; customer: Customer },
  req: CapiRequest,
  now = Date.now(),
) {
  const c = order.customer;
  const first = c.name.trim().split(/\s+/)[0]!.toLowerCase();
  const city = (DISTRICTS[c.districtCode] ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const userData: Record<string, unknown> = {
    // Meta wants digits only, with the country code: 8801712345678.
    ph: [await sha256(c.phone.replace(/\D/g, ''))],
    fn: [await sha256(first)],
    country: [await sha256('bd')],
    ...(city ? { ct: [await sha256(city)] } : {}),
    ...(c.email ? { em: [await sha256(c.email.trim().toLowerCase())] } : {}),
    ...(req.ip ? { client_ip_address: req.ip } : {}),
    ...(req.userAgent ? { client_user_agent: req.userAgent } : {}),
    ...(cookieValue(req.cookie, '_fbp') ? { fbp: cookieValue(req.cookie, '_fbp') } : {}),
    ...(cookieValue(req.cookie, '_fbc') ? { fbc: cookieValue(req.cookie, '_fbc') } : {}),
  };
  return {
    event_name: 'Purchase',
    event_time: Math.floor(now / 1000),
    event_id: order.reference,
    action_source: 'website',
    event_source_url: req.url,
    user_data: userData,
    custom_data: {
      currency: 'BDT',
      value: order.totalMinor / 100,
      order_id: order.reference,
      content_type: 'product',
      content_ids: order.lines.map((l) => l.variantId),
      contents: order.lines.map((l) => ({ id: l.variantId, quantity: l.quantity, item_price: l.unitPriceMinor / 100 })),
      num_items: order.lines.reduce((n, l) => n + l.quantity, 0),
    },
  };
}

/** Sends one order's Purchase to Meta. Returns what happened; never throws. */
export async function sendPurchaseToMeta(
  env: CapiEnv,
  db: D1Database,
  order: { orderId: string; reference: string; totalMinor: number; customer: Customer },
  req: CapiRequest,
  fetcher: typeof fetch = fetch,
): Promise<'sent' | 'off' | 'failed'> {
  try {
    const [{ meta_pixel_id: pixel }, testCode] = await Promise.all([getAnalytics(db), getSetting(db, 'meta_test_event_code')]);
    if (!env.META_CAPI_TOKEN || !pixel) return 'off';
    if (env.ENVIRONMENT !== 'production' && !testCode) return 'off';
    const { results: lines } = await db
      .prepare('SELECT variant_id AS variantId, quantity, unit_price_minor AS unitPriceMinor FROM order_lines WHERE order_id = ? ORDER BY line_no')
      .bind(order.orderId)
      .all<CapiLine>();
    const event = await purchaseEvent({ ...order, lines }, req);
    const res = await fetcher(`https://graph.facebook.com/${GRAPH_VERSION}/${pixel}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The token goes in the body, never in a URL that could end up in logs.
      body: JSON.stringify({ data: [event], access_token: env.META_CAPI_TOKEN, ...(testCode ? { test_event_code: testCode } : {}) }),
    });
    if (!res.ok) {
      console.error('meta capi refused', res.status, (await res.text()).slice(0, 300));
      return 'failed';
    }
    return 'sent';
  } catch (e) {
    console.error('meta capi failed', String(e).slice(0, 200));
    return 'failed';
  }
}
