import { DISTRICTS, type DistrictCode } from '../domain/bd';
import { formatBdt } from '../domain/money';
import type { Customer } from '../domain/checkout';
import { openCustomer } from '../domain/crypto';
import { CONTACT } from '../lib/shop';
import { mailFrom, type MailEnv } from './mail';

// New-order alerts to the owner's Telegram. The bot token is a Worker secret
// (TELEGRAM_BOT_TOKEN, set by the owner); the chat id is chosen in the admin
// and kept in the settings table. Alerts include the customer's name, address
// and phone (owner's decision, 2 Nov 2026), so the chat must stay staff only.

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
export async function sendTelegram(env: NotifyEnv, db: D1Database, text: string, html = false): Promise<boolean> {
  const chatId = await getSetting(db, CHAT_KEY);
  if (!env.TELEGRAM_BOT_TOKEN || !chatId) return false;
  const body = { chat_id: chatId, text, disable_web_page_preview: true, ...(html ? { parse_mode: 'HTML' } : {}) };
  let res = await telegram(env.TELEGRAM_BOT_TOKEN, 'sendMessage', body);
  const moved = res.parameters?.migrate_to_chat_id;
  if (!res.ok && moved) {
    await setSetting(db, CHAT_KEY, String(moved));
    res = await telegram(env.TELEGRAM_BOT_TOKEN, 'sendMessage', { ...body, chat_id: moved });
  }
  if (!res.ok) console.error('telegram send failed', res.description);
  return res.ok;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The staff alert for a new order, laid out like the old WooCommerce
 * "New Order" email: items, totals, payment, and the customer's name,
 * address and phone (owner's choice, so the team can act straight away).
 */
export function orderAlertText(o: {
  reference: string;
  source: string;
  createdAt: string;
  lines: { title: string; size: string | null; quantity: number; lineTotalMinor: number }[];
  subtotal: number;
  shipping: number;
  zone: string;
  discount: number;
  coupon: string | null;
  total: number;
  district: string;
  customer: Customer | null;
  adminUrl: string | null;
}): string {
  const date = new Date(o.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const c = o.customer;
  const phone = c?.phone.replace(/^\+88/, '');
  return [
    `🛒 <b>New Order: #${o.reference}</b>${o.source !== 'website' ? ` (${esc(o.source)})` : ''}`,
    c ? `You've received the following order from <b>${esc(c.name)}</b>:` : '',
    `<b>[Order #${o.reference}]</b> (${date})`,
    '',
    '<b>Product</b>',
    ...o.lines.map((l) => `• ${esc(l.title)}${l.size ? ` – SIZE ${esc(l.size.toUpperCase())}` : ''} × ${l.quantity} = ${formatBdt(l.lineTotalMinor)}`),
    '',
    `Subtotal: ${formatBdt(o.subtotal)}`,
    o.discount ? `Discount (${esc(o.coupon ?? '')}): −${formatBdt(o.discount)}` : '',
    `Shipping: ${formatBdt(o.shipping)} (${o.zone === 'inside-dhaka' ? 'Inside Dhaka' : 'Outside Dhaka'})`,
    'Payment method: Cash on delivery',
    `<b>Total: ${formatBdt(o.total)}</b>`,
    '',
    '<b>Billing address</b>',
    c ? esc(c.name) : '(customer details could not be read)',
    c ? esc(c.address) : '',
    esc(o.district),
    phone ? `📞 ${phone}` : '',
    c?.email ? `✉️ ${esc(c.email)}` : '',
    c?.note ? `📝 ${esc(c.note)}` : '',
    o.adminUrl ? `\n<a href="${o.adminUrl}">Open order in admin</a>` : '',
  ]
    .filter((line, i, all) => line !== '' || (all[i - 1] !== '' && i > 0))
    .join('\n');
}

// The owner's inbox for new order emails, like the old WooCommerce "New order"
// email. Changed in admin Settings; never saved means the shop's contact email,
// saved empty means off.
const ALERT_EMAIL_KEY = 'order_alert_email';
const EMAIL_PATTERN = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export async function getAlertEmail(db: D1Database): Promise<string> {
  const saved = await getSetting(db, ALERT_EMAIL_KEY);
  return saved === null ? CONTACT.email : saved;
}

/** Saves the alert inbox; empty turns the emails off. Returns false if it is not an email address. */
export async function saveAlertEmail(db: D1Database, raw: string): Promise<boolean> {
  const value = raw.trim().toLowerCase();
  if (value && !EMAIL_PATTERN.test(value)) return false;
  await setSetting(db, ALERT_EMAIL_KEY, value);
  return true;
}

/** The same alert as an email: the Telegram HTML kept line by line, plus a plain text copy. */
export function orderAlertEmail(alertHtml: string, reference: string) {
  const text = alertHtml
    .replace(/<a href="([^"]*)">([^<]*)<\/a>/g, '$2: $1')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:16px;font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#111"><div style="white-space:pre-line;max-width:600px">${alertHtml}</div></body></html>`;
  return { subject: `[Ring Hut]: New order #${reference}`, html, text };
}

/** Sends the alert email to the owner's inbox. Returns false when off or when sending failed. */
export async function sendAlertEmail(env: MailEnv, db: D1Database, alertHtml: string, reference: string): Promise<boolean> {
  try {
    const to = await getAlertEmail(db);
    if (!env.EMAIL || !to) return false;
    const mail = orderAlertEmail(alertHtml, reference);
    await env.EMAIL.send({ to, from: mailFrom(env), subject: mail.subject, html: mail.html, text: mail.text });
    return true;
  } catch (err) {
    console.error('order alert email failed', err);
    return false;
  }
}

/** Builds the alert for one order and sends it to Telegram and the owner's inbox. Never throws: an alert must not break checkout. */
export async function notifyNewOrder(env: NotifyEnv & MailEnv, db: D1Database, orderId: string) {
  try {
    const order = await db
      .prepare(
        `SELECT reference, source, created_at AS createdAt, subtotal_minor AS subtotal, shipping_minor AS shipping,
                shipping_zone AS zone, discount_minor AS discount, coupon_code AS coupon, total_minor AS total,
                district_code AS district, customer_cipher AS cipher
         FROM orders WHERE id = ?`,
      )
      .bind(orderId)
      .first<{
        reference: string; source: string; createdAt: string; subtotal: number; shipping: number; zone: string;
        discount: number; coupon: string | null; total: number; district: DistrictCode; cipher: string;
      }>();
    if (!order) return;
    const { results: lines } = await db
      .prepare('SELECT title, ring_size AS size, quantity, line_total_minor AS lineTotalMinor FROM order_lines WHERE order_id = ? ORDER BY line_no')
      .bind(orderId)
      .all<{ title: string; size: string | null; quantity: number; lineTotalMinor: number }>();
    let customer: Customer | null = null;
    try {
      customer = await openCustomer(order.cipher, orderId, env.CUSTOMER_DATA_KEY);
    } catch {
      // Still send the order; staff can open it in the admin.
    }
    const text = orderAlertText({
      ...order,
      lines,
      district: DISTRICTS[order.district] ?? order.district,
      customer,
      adminUrl: env.ADMIN_ORIGIN ? `${env.ADMIN_ORIGIN}/admin/orders/${order.reference}` : null,
    });
    // Each channel on its own, so one being down does not stop the other.
    await Promise.all([
      sendTelegram(env, db, text, true).catch((err) => console.error('telegram notify failed', err)),
      sendAlertEmail(env, db, text, order.reference),
    ]);
  } catch (err) {
    console.error('telegram notify failed', err);
  }
}
