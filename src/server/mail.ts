import type { Customer } from '../domain/checkout';
import { openCustomer } from '../domain/crypto';
import { formatBdt } from '../domain/money';
import { CONTACT, whatsappUrl } from '../lib/shop';

// Order status emails to customers who gave an email at checkout, sent with
// Cloudflare Email Sending (the EMAIL binding). Without the binding or an
// email address nothing is sent. Sending never breaks an order or a status change.

export type MailEnv = { EMAIL?: { send(msg: Record<string, unknown>): Promise<unknown> }; CUSTOMER_DATA_KEY?: string; MAIL_FROM_NAME?: string };

export const mailFrom = (env: MailEnv) => ({ email: 'orders@ringhutbd.com', name: env.MAIL_FROM_NAME ?? 'Ring Hut BD' });

export type MailKind = 'placed' | 'confirmed' | 'packed' | 'shipped' | 'delivered' | 'cancelled' | 'returned';
export type CancelReason = 'out_of_stock' | 'customer_request' | 'unreachable' | 'other';

export const CANCEL_REASONS: Record<CancelReason, string> = {
  out_of_stock: 'Out of stock',
  customer_request: 'Customer asked to cancel',
  unreachable: 'Could not reach customer',
  other: 'Other',
};

const STATUS_TEXT: Record<MailKind, { subject: string; title: string; bn: string }> = {
  placed: { subject: 'আমরা আপনার অর্ডার পেয়েছি', title: 'অর্ডার পেয়েছি', bn: 'ধন্যবাদ! আপনার অর্ডারটি আমরা পেয়েছি। অর্ডারের প্রতিটা ধাপে আপনাকে ইমেইলে জানানো হবে। পণ্য হাতে পেয়ে টাকা দেবেন।' },
  confirmed: { subject: 'আপনার অর্ডার কনফার্ম হয়েছে', title: 'অর্ডার কনফার্ম হয়েছে', bn: 'আপনার অর্ডার কনফার্ম হয়েছে। এখন রিং প্রস্তুত করা হচ্ছে।' },
  packed: { subject: 'আপনার অর্ডার প্রস্তুত করা হচ্ছে', title: 'প্যাকিং হয়েছে', bn: 'আপনার রিং প্যাক করা হয়েছে, শিগগিরই কুরিয়ারে পাঠানো হবে।' },
  shipped: { subject: 'আপনার অর্ডার পাঠানো হয়েছে', title: 'অর্ডার পাঠানো হয়েছে', bn: 'আপনার অর্ডার কুরিয়ারে পাঠানো হয়েছে। ডেলিভারি ম্যানকে টাকা দিয়ে পণ্য বুঝে নিন।' },
  delivered: { subject: 'আপনার অর্ডার ডেলিভারি হয়েছে', title: 'ডেলিভারি সম্পন্ন', bn: 'আপনার অর্ডার ডেলিভারি হয়েছে। Ring Hut থেকে কেনার জন্য ধন্যবাদ। কোনো সমস্যা হলে ৭ দিনের মধ্যে জানান।' },
  cancelled: { subject: 'আপনার অর্ডার বাতিল করা হয়েছে', title: 'অর্ডার বাতিল হয়েছে', bn: 'আপনার অর্ডারটি বাতিল করা হয়েছে। আপনাকে কোনো টাকা দিতে হবে না।' },
  returned: { subject: 'আপনার ফেরত দেওয়া পণ্য পেয়েছি', title: 'পণ্য ফেরত পেয়েছি', bn: 'আপনার ফেরত দেওয়া পণ্যটি আমরা পেয়েছি। রিফান্ড হলে bKash বা Nagad এ পাঠানো হবে।' },
};

const CANCEL_BN: Record<CancelReason, string> = {
  out_of_stock: 'দুঃখিত, আপনার বেছে নেওয়া সাইজটির স্টক শেষ হয়ে গেছে। অন্য সাইজ বা ডিজাইন চাইলে আমাদের WhatsApp এ জানান।',
  customer_request: 'আপনার অনুরোধে অর্ডারটি বাতিল করা হয়েছে।',
  unreachable: 'আপনার নম্বরে যোগাযোগ করা যায়নি, তাই অর্ডারটি বাতিল করা হয়েছে। আবার অর্ডার করতে চাইলে স্বাগতম।',
  other: '',
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export type MailOrder = {
  reference: string;
  lines: { title: string; size: string | null; quantity: number; lineTotalMinor: number }[];
  subtotal: number;
  shipping: number;
  discount: number;
  total: number;
};

/** Builds subject, HTML and plain text for one status email. All wording is Bangla; product names and amounts stay as they are. */
export function buildStatusEmail(kind: MailKind, order: MailOrder, customer: Customer, reason?: CancelReason) {
  const t = STATUS_TEXT[kind];
  const extra = kind === 'cancelled' && reason ? CANCEL_BN[reason] : '';
  const subject = `${t.subject} · Ring Hut #${order.reference}`;
  const cell = 'padding:8px;border-bottom:1px solid #2c2c31';
  const rows = order.lines
    .map(
      (l) =>
        `<tr><td style="${cell}">${esc(l.title)}${l.size ? ` · সাইজ ${esc(l.size)}` : ''}</td><td style="${cell};text-align:center">${l.quantity}</td><td style="${cell};text-align:right">${formatBdt(l.lineTotalMinor)}</td></tr>`,
    )
    .join('');
  const totals = [
    ['সাবটোটাল', formatBdt(order.subtotal)],
    ...(order.discount ? [['ছাড়', `-${formatBdt(order.discount)}`]] : []),
    ['ডেলিভারি চার্জ', formatBdt(order.shipping)],
    ['পেমেন্ট', 'ক্যাশ অন ডেলিভারি'],
    ['সর্বমোট', formatBdt(order.total)],
  ]
    .map(([k, v], i, all) => `<tr><td colspan="2" style="padding:6px 8px;${i === all.length - 1 ? 'font-weight:bold;' : ''}">${k}</td><td style="padding:6px 8px;text-align:right;${i === all.length - 1 ? 'font-weight:bold;' : ''}">${v}</td></tr>`)
    .join('');
  const html = `<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"></head><body style="margin:0;background:#0a0a0b;font-family:'Noto Sans Bengali','Hind Siliguri',Arial,sans-serif;color:#ececea">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0b"><tr><td align="center" style="padding:24px 12px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#121214;border:1px solid #2c2c31">
<tr><td style="padding:24px;background:linear-gradient(100deg,#f1dcab,#d4a956);color:#0a0a0b">
<div style="font-size:12px;letter-spacing:2px;font-weight:bold">RING HUT BD</div>
<div style="font-size:26px;font-weight:bold;margin-top:6px;line-height:1.3">${t.title}</div>
<div style="font-size:15px;margin-top:4px">অর্ডার নম্বর: #${order.reference}</div></td></tr>
<tr><td style="padding:24px">
<p style="margin:0 0 12px">প্রিয় ${esc(customer.name)},</p>
<p style="margin:0 0 12px;line-height:1.7">${t.bn}${extra ? `<br>${extra}` : ''}</p>
<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;font-size:14px;color:#ececea">
<tr><th align="left" style="${cell}">পণ্য</th><th style="${cell}">পরিমাণ</th><th align="right" style="${cell}">মূল্য</th></tr>
${rows}${totals}</table>
<p style="margin:20px 0 4px;font-size:13px;color:#9a9ca2">ডেলিভারির ঠিকানা</p>
<p style="margin:0;font-size:14px;line-height:1.6">${esc(customer.name)}<br>${esc(customer.address)}<br>${esc(customer.phone.replace(/^\+88/, ''))}</p>
<p style="margin:24px 0 0;font-size:13px;line-height:1.7;color:#9a9ca2">কোনো প্রশ্ন থাকলে এই ইমেইলের উত্তর দিন অথবা <a href="${whatsappUrl(`Order #${order.reference}`)}" style="color:#e2c07c">WhatsApp এ মেসেজ দিন</a>।<br>Ring Hut BD · ${CONTACT.phones[0].display}</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [
    `${t.title}`,
    `অর্ডার নম্বর: #${order.reference}`,
    '',
    `প্রিয় ${customer.name},`,
    t.bn,
    extra,
    '',
    ...order.lines.map((l) => `- ${l.title}${l.size ? ` (সাইজ ${l.size})` : ''} x${l.quantity}: ${formatBdt(l.lineTotalMinor)}`),
    `সাবটোটাল: ${formatBdt(order.subtotal)}`,
    order.discount ? `ছাড়: -${formatBdt(order.discount)}` : '',
    `ডেলিভারি চার্জ: ${formatBdt(order.shipping)}`,
    `সর্বমোট (ক্যাশ অন ডেলিভারি): ${formatBdt(order.total)}`,
    '',
    'ডেলিভারির ঠিকানা:',
    `${customer.name}, ${customer.address}, ${customer.phone.replace(/^\+88/, '')}`,
    '',
    `Ring Hut BD · ${CONTACT.phones[0].display} · ${CONTACT.email}`,
  ]
    .filter((l, i, all) => l !== '' || all[i - 1] !== '')
    .join('\n');
  return { subject, html, text };
}

/** Loads the order, decrypts the customer and sends the email. Returns what happened. */
export async function sendOrderEmail(env: MailEnv, db: D1Database, orderId: string, kind: MailKind, reason?: CancelReason): Promise<'sent' | 'no_email' | 'not_configured' | 'failed'> {
  try {
    if (!env.EMAIL) return 'not_configured';
    const o = await db
      .prepare(
        `SELECT reference, subtotal_minor AS subtotal, shipping_minor AS shipping, discount_minor AS discount,
                total_minor AS total, customer_cipher AS cipher FROM orders WHERE id = ?`,
      )
      .bind(orderId)
      .first<{ reference: string; subtotal: number; shipping: number; discount: number; total: number; cipher: string }>();
    if (!o) return 'failed';
    const customer = await openCustomer(o.cipher, orderId, env.CUSTOMER_DATA_KEY);
    if (!customer.email) return 'no_email';
    const { results: lines } = await db
      .prepare('SELECT title, ring_size AS size, quantity, line_total_minor AS lineTotalMinor FROM order_lines WHERE order_id = ? ORDER BY line_no')
      .bind(orderId)
      .all<{ title: string; size: string | null; quantity: number; lineTotalMinor: number }>();
    const mail = buildStatusEmail(kind, { ...o, lines }, customer, reason);
    await env.EMAIL.send({
      to: customer.email,
      from: mailFrom(env),
      replyTo: CONTACT.email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    });
    return 'sent';
  } catch (err) {
    console.error('order email failed', err);
    return 'failed';
  }
}
