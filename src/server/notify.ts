import { DISTRICTS, type DistrictCode } from '../domain/bd';
import { formatBdt } from '../domain/money';

// New-order alerts to the owner's Telegram. The bot token is a Worker secret
// (TELEGRAM_BOT_TOKEN, set by the owner); the chat id is chosen in the admin
// and kept in the settings table. Messages carry no customer name, phone or
// address: staff open the admin link to see those.

export type NotifyEnv = { TELEGRAM_BOT_TOKEN?: string; ADMIN_ORIGIN?: string };
export type TelegramChat = { id: string; name: string; type: string };

const CHAT_KEY = 'telegram_chat_id';
const CHAT_NAME_KEY = 'telegram_chat_name';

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

type TgResponse = { ok: boolean; result?: unknown; description?: string; parameters?: { migrate_to_chat_id?: number } };

async function telegram(token: string, method: string, body?: unknown): Promise<TgResponse> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return (await res.json()) as TgResponse;
}

export async function telegramStatus(env: NotifyEnv, db: D1Database) {
  return { hasToken: Boolean(env.TELEGRAM_BOT_TOKEN), chatId: await getSetting(db, CHAT_KEY), chatName: await getSetting(db, CHAT_NAME_KEY) };
}

type RawChat = { id: number; type: string; title?: string; first_name?: string; last_name?: string };
type RawUpdate = Partial<Record<'message' | 'edited_message' | 'channel_post' | 'my_chat_member', { chat: RawChat; migrate_to_chat_id?: number; new_chat_member?: { status: string } }>>;

/**
 * Chats the bot has seen in the last day: private chats, groups it was added
 * to (even if nobody wrote there, thanks to the "added" event) and channels.
 * A group upgraded to a supergroup is listed under its new id.
 */
export async function findTelegramChats(env: NotifyEnv): Promise<{ ok: true; chats: TelegramChat[] } | { ok: false; reason: 'no_token' | 'bad_token' }> {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, reason: 'no_token' };
  // Default updates include my_chat_member, so a group the bot was added to shows up.
  const updates = await telegram(env.TELEGRAM_BOT_TOKEN, 'getUpdates');
  if (!updates.ok) return { ok: false, reason: 'bad_token' };
  const chats = new Map<string, TelegramChat>();
  const removed = new Set<string>();
  const migrated = new Map<string, string>();
  for (const u of (updates.result as RawUpdate[]) ?? []) {
    for (const part of [u.message, u.edited_message, u.channel_post, u.my_chat_member]) {
      if (!part?.chat) continue;
      const id = String(part.chat.id);
      if (part.migrate_to_chat_id) migrated.set(id, String(part.migrate_to_chat_id));
      const status = part.new_chat_member?.status;
      if (status === 'left' || status === 'kicked') removed.add(id);
      else if (status) removed.delete(id);
      const name = part.chat.title ?? [part.chat.first_name, part.chat.last_name].filter(Boolean).join(' ') ?? id;
      chats.set(id, { id, name: name || id, type: part.chat.type });
    }
  }
  for (const [from, to] of migrated) {
    const old = chats.get(from);
    chats.delete(from);
    if (old && !chats.has(to)) chats.set(to, { ...old, id: to, type: 'supergroup' });
  }
  for (const id of removed) chats.delete(id);
  // Groups first: that is usually what the shop wants.
  const order = (t: string) => (t === 'private' ? 1 : 0);
  return { ok: true, chats: [...chats.values()].sort((a, b) => order(a.type) - order(b.type)) };
}

/** Saves the chosen chat and sends a confirmation there. */
export async function chooseTelegramChat(env: NotifyEnv, db: D1Database, chat: TelegramChat) {
  await setSetting(db, CHAT_KEY, chat.id);
  await setSetting(db, CHAT_NAME_KEY, chat.name);
  return sendTelegram(env, db, '✅ Ring Hut: নতুন অর্ডারের খবর এখন এই চ্যাটে আসবে।');
}

/** Sends to the saved chat. Follows a group's move to a supergroup automatically. */
export async function sendTelegram(env: NotifyEnv, db: D1Database, text: string): Promise<boolean> {
  const chatId = await getSetting(db, CHAT_KEY);
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return false;
  const body = { chat_id: chatId, text, disable_web_page_preview: true };
  let res = await telegram(env.TELEGRAM_BOT_TOKEN, 'sendMessage', body);
  const moved = res.parameters?.migrate_to_chat_id;
  if (!res.ok && moved) {
    await setSetting(db, CHAT_KEY, String(moved));
    res = await telegram(env.TELEGRAM_BOT_TOKEN, 'sendMessage', { ...body, chat_id: moved });
  }
  if (!res.ok) console.error('telegram send failed', res.description);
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
