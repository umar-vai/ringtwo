import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseTelegramChat, findTelegramChats, getAlertEmail, getSetting, notifyNewOrder, orderAlertEmail, saveAlertEmail, sendTelegram } from '../src/server/notify';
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
  it('lists groups the bot was added to, even with no messages, groups first', async () => {
    mockTelegram([
      { message: { chat: { id: 111, type: 'private', first_name: 'Umar' } } },
      { my_chat_member: { chat: { id: -500, type: 'group', title: 'Ring Hut Team' }, new_chat_member: { status: 'member' } } },
      { my_chat_member: { chat: { id: -600, type: 'group', title: 'Old Group' }, new_chat_member: { status: 'left' } } },
    ]);
    const r = await findTelegramChats(tgEnv);
    expect(r).toEqual({
      ok: true,
      chats: [
        { id: '-500', name: 'Ring Hut Team', type: 'group' },
        { id: '111', name: 'Umar', type: 'private' },
      ],
    });
  });

  it('lists an upgraded group under its new supergroup id', async () => {
    mockTelegram([
      { message: { chat: { id: -500, type: 'group', title: 'Team' } } },
      { message: { chat: { id: -500, type: 'group', title: 'Team' }, migrate_to_chat_id: -100500 } },
    ]);
    const r = await findTelegramChats(tgEnv);
    expect(r.ok && r.chats).toEqual([{ id: '-100500', name: 'Team', type: 'supergroup' }]);
  });

  it('saves the chosen chat and follows a later group upgrade when sending', async () => {
    const sent = mockTelegram();
    expect(await chooseTelegramChat(tgEnv, db, { id: '-500', name: 'Ring Hut Team', type: 'group' })).toBe(true);
    expect(await getSetting(db, 'telegram_chat_id')).toBe('-500');
    expect(sent.at(-1)!.body.chat_id).toBe('-500');

    vi.restoreAllMocks();
    const calls: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init!.body));
      calls.push(body.chat_id);
      return body.chat_id === '-500'
        ? Response.json({ ok: false, description: 'group upgraded', parameters: { migrate_to_chat_id: -100500 } })
        : Response.json({ ok: true });
    });
    expect(await sendTelegram(tgEnv, db, 'hello')).toBe(true);
    expect(calls).toEqual(['-500', -100500]);
    expect(await getSetting(db, 'telegram_chat_id')).toBe('-100500');
  });

  it('explains a missing token', async () => {
    expect(await findTelegramChats({})).toEqual({ ok: false, reason: 'no_token' });
  });

  it('sends the order like the old WooCommerce email, with customer details, safely escaped', async () => {
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('telegram_chat_id', '222')"),
      db.prepare("INSERT OR IGNORE INTO products (id, slug, title, status, in_stock) VALUES ('np1','notify-ring','Notify Onyx Ring','active',1)"),
      db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES ('nv1','np1','NT-22','US 12',450000,5)"),
    ]);
    const r = await createOrder(
      db,
      env,
      {
        customer: { name: 'Nur <b>Dalim</b>', phone: '+8801799999999', districtCode: 'BD-09', address: 'Sarkarbari, Matlab Uttar', note: '', email: 'nur@example.com' },
        lines: [{ variantId: 'nv1', quantity: 2 }],
      },
      `notify-test-${crypto.randomUUID()}`,
    );
    if (r.status !== 'created') throw new Error('setup');
    const sent = mockTelegram();
    await notifyNewOrder({ ...tgEnv, CUSTOMER_DATA_KEY: env.CUSTOMER_DATA_KEY }, db, r.orderId);
    const body = sent[0]!.body;
    const text = String(body.text);
    expect(body.parse_mode).toBe('HTML');
    expect(text).toContain(`<b>New Order: #${r.reference}</b>`);
    expect(text).toContain('from <b>Nur &lt;b&gt;Dalim&lt;/b&gt;</b>');
    expect(text).toContain('Notify Onyx Ring – SIZE US 12 × 2 = Tk 9,000');
    expect(text).toContain('Shipping: Tk 130 (Outside Dhaka)');
    expect(text).toContain('Payment method: Cash on delivery');
    expect(text).toContain('<b>Total: Tk 9,130</b>');
    expect(text).toContain('Sarkarbari, Matlab Uttar');
    expect(text).toContain('Chandpur');
    expect(text).toContain('📞 01799999999');
    expect(text).toContain('✉️ nur@example.com');
    expect(text).toContain(`https://admin.example.com/admin/orders/${r.reference}`);
  });

  it('never throws when Telegram is down', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const anyOrder = await db.prepare('SELECT id FROM orders LIMIT 1').first<{ id: string }>();
    await expect(notifyNewOrder(tgEnv, db, anyOrder?.id ?? 'none')).resolves.toBeUndefined();
  });
});

describe('new order email to the owner', () => {
  it('goes to the shop inbox until changed, and can be turned off', async () => {
    await db.prepare("DELETE FROM settings WHERE key = 'order_alert_email'").run();
    expect(await getAlertEmail(db)).toBe('ringhut9@gmail.com');
    expect(await saveAlertEmail(db, 'not an email')).toBe(false);
    expect(await saveAlertEmail(db, ' Team@Example.com ')).toBe(true);
    expect(await getAlertEmail(db)).toBe('team@example.com');
    expect(await saveAlertEmail(db, '')).toBe(true);
    expect(await getAlertEmail(db)).toBe('');
    await db.prepare("DELETE FROM settings WHERE key = 'order_alert_email'").run();
  });

  it('turns the alert into an email with a plain text copy', () => {
    const m = orderAlertEmail('🛒 <b>New Order: #RH1</b>\nfrom <b>A &lt;b&gt;</b>\n<a href="https://x.test/o">Open order in admin</a>', 'RH1');
    expect(m.subject).toBe('[Ring Hut]: New order #RH1');
    expect(m.html).toContain('<b>New Order: #RH1</b>');
    expect(m.text).toBe('🛒 New Order: #RH1\nfrom A <b>\nOpen order in admin: https://x.test/o');
  });

  it('emails each new order, and Telegram being down does not stop the email', async () => {
    await db.prepare("DELETE FROM settings WHERE key = 'order_alert_email'").run();
    const r = await createOrder(
      db,
      env,
      { customer: { name: 'Mail Test', phone: '+8801788888888', districtCode: 'BD-13', address: 'Mirpur', note: '' }, lines: [{ variantId: 'nv1', quantity: 1 }] },
      `notify-mail-${crypto.randomUUID()}`,
    );
    if (r.status !== 'created') throw new Error('setup');
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent: Record<string, unknown>[] = [];
    const EMAIL = { send: async (m: Record<string, unknown>) => void sent.push(m) };
    await notifyNewOrder({ ...tgEnv, EMAIL, CUSTOMER_DATA_KEY: env.CUSTOMER_DATA_KEY }, db, r.orderId);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('ringhut9@gmail.com');
    expect(sent[0]!.subject).toBe(`[Ring Hut]: New order #${r.reference}`);
    expect(String(sent[0]!.text)).toContain('Mail Test');
    expect(String(sent[0]!.text)).toContain('Notify Onyx Ring');
  });
});
