import { DISTRICTS, type DistrictCode } from '../domain/bd';
import { formatBdt } from '../domain/money';

// New-order alerts to the owner's Telegram. The bot token is a Worker secret
// (TELEGRAM_BOT_TOKEN, set by the owner); the chat id is found from the admin
// and kept in the settings table. Messages carry no customer name, phone or
// address: staff open the admin link to see those.

export type NotifyEnv = { TELEGRAM_BOT_TOKEN?: string; ADMIN_ORIGIN?: string };

const CHAT_KEY = 'telegram_chat_id';

export async function getSetting(db: D1Database, key: string) {
  return (await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string) {
  await db
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(key, value)
    .run();
}

async function telegram(token: string, method: string, body?: unknown) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return (await res.json()) as { ok: boolean; result?: unknown; description?: string };
}

export async function telegramStatus(env: NotifyEnv, db: D1Database) {
  return { hasToken: Boolean(env.TELEGRAM_BOT_TOKEN), chatId: await getSetting(db, CHAT_KEY) };
}

/**
 * Finds the chat of the most recent message sent to the bot, saves it and
 * sends a confirmation there. The owner messages the bot first.
 */
export async function connectTelegram(env: NotifyEnv, db: D1Database): Promise<{ ok: true; name: string } | { ok: false; reason: string }> {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, reason: 'no_token' };
  const updates = await telegram(env.TELEGRAM_BOT_TOKEN, 'getUpdates');
  if (!updates.ok) return { ok: false, reason: 'bad_token' };
  const list = (updates.result as { message?: { chat: { id: number; first_name?: string; title?: string } } }[]) ?? [];
  const chat = list.map((u) => u.message?.chat).filter(Boolean).at(-1);
  if (!chat) return { ok: false, reason: 'no_message' };
  await setSetting(db, CHAT_KEY, String(chat.id));
  await telegram(env.TELEGRAM_BOT_TOKEN, 'sendMessage', {
    chat_id: chat.id,
    text: '✅ Ring Hut: নতুন অর্ডারের খবর এখন এই চ্যাটে আসবে।',
  });
  return { ok: true, name: chat.title ?? chat.first_name ?? String(chat.id) };
}

export async function sendTelegram(env: NotifyEnv, db: D1Database, text: string) {
  const chatId = await getSetting(db, CHAT_KEY);
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return false;
  const res = await telegram(env.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });
  return res.ok;
}

/** Builds and sends the alert for one order. Never throws: an alert must not break checkout. */
export async function notifyNewOrder(env: NotifyEnv, db: D1Database, orderId: string) {
  try {
    const order = await db
      .prepare(
        `SELECT reference, source, total_minor AS total, discount_minor AS discount, district_code AS district, coupon_code AS coupon
         FROM orders WHERE id = ?`,
      )
      .bind(orderId)
      .first<{ reference: string; source: string; total: number; discount: number; district: DistrictCode; coupon: string | null }>();
    if (!order) return;
    const { results: lines } = await db
      .prepare('SELECT title, ring_size AS size, quantity FROM order_lines WHERE order_id = ? ORDER BY line_no')
      .bind(orderId)
      .all<{ title: string; size: string | null; quantity: number }>();
    const text = [
      `🛒 নতুন অর্ডার ${order.reference}${order.source !== 'website' ? ` (${order.source})` : ''}`,
      ...lines.map((l) => `• ${l.title}${l.size ? `, সাইজ ${l.size}` : ''} × ${l.quantity}`),
      `মোট (COD): ${formatBdt(order.total)}${order.discount ? ` · কুপন ${order.coupon}` : ''}`,
      `জেলা: ${DISTRICTS[order.district] ?? order.district}`,
      env.ADMIN_ORIGIN ? `${env.ADMIN_ORIGIN}/admin/orders/${order.reference}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    await sendTelegram(env, db, text);
  } catch (err) {
    console.error('telegram notify failed', err);
  }
}
