import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectTelegram, getSetting, notifyNewOrder } from '../src/server/notify';
import { createOrder } from '../src/server/orders';

const db = env.DB;
const tgEnv = { TELEGRAM_BOT_TOKEN: 'test-token', ADMIN_ORIGIN: 'https://admin.example.com' };

function mockTelegram(updates: unknown[] = []) {
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = String(input).split('/').at(-1)!;
    if (init?.body) sent.push({ method, body: JSON.parse(String(init.body)) });
    return Response.json(method === 'getUpdates' ? { ok: true, result: updates } : { ok: true, result: {} });
  });
  return sent;
}

afterEach(() => vi.restoreAllMocks());

describe('telegram alerts', () => {
  it('connects to the chat that last messaged the bot', async () => {
    const sent = mockTelegram([{ message: { chat: { id: 111, first_name: 'Old' } } }, { message: { chat: { id: 222, first_name: 'Umar' } } }]);
    expect(await connectTelegram(tgEnv, db)).toEqual({ ok: true, name: 'Umar' });
    expect(await getSetting(db, 'telegram_chat_id')).toBe('222');
    expect(sent[0]!.body.chat_id).toBe(222);
  });

  it('explains what is missing', async () => {
    expect(await connectTelegram({}, db)).toEqual({ ok: false, reason: 'no_token' });
    mockTelegram([]);
    expect(await connectTelegram(tgEnv, db)).toEqual({ ok: false, reason: 'no_message' });
  });

  it('sends order details without customer name, phone or address', async () => {
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('telegram_chat_id', '222')"),
      db.prepare("INSERT OR IGNORE INTO products (id, slug, title, status, in_stock) VALUES ('np1','notify-ring','Notify Onyx Ring','active',1)"),
      db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES ('nv1','np1','NT-22','22',450000,5)"),
    ]);
    const r = await createOrder(
      db,
      env,
      { customer: { name: 'Secret Name', phone: '+8801799999999', districtCode: 'BD-10', address: 'Secret Road 7', note: '' }, lines: [{ variantId: 'nv1', quantity: 2 }] },
      `notify-test-${crypto.randomUUID()}`,
    );
    if (r.status !== 'created') throw new Error('setup');
    const sent = mockTelegram();
    await notifyNewOrder(tgEnv, db, r.orderId);
    const text = String(sent[0]!.body.text);
    expect(text).toContain(r.reference);
    expect(text).toContain('Notify Onyx Ring, সাইজ 22 × 2');
    expect(text).toContain('Tk 9,130');
    expect(text).toContain('Chattogram');
    expect(text).toContain(`https://admin.example.com/admin/orders/${r.reference}`);
    expect(text).not.toMatch(/Secret|8801799999999/);
  });

  it('never throws when Telegram is down', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const anyOrder = await db.prepare('SELECT id FROM orders LIMIT 1').first<{ id: string }>();
    await expect(notifyNewOrder(tgEnv, db, anyOrder?.id ?? 'none')).resolves.toBeUndefined();
  });
});
