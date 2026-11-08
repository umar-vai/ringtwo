import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { buildStatusEmail, sendOrderEmail } from '../src/server/mail';
import { createOrder } from '../src/server/orders';

const db = env.DB;
const order = { reference: 'RHTEST123', lines: [{ title: 'Onyx <Ring>', size: '22', quantity: 1, lineTotalMinor: 450000 }], subtotal: 450000, shipping: 7000, discount: 0, total: 457000 };
const customer = { name: 'Rafi', phone: '+8801711111111', districtCode: 'BD-13' as const, address: 'House 1, Mirpur', note: '', email: 'rafi@example.com' };

describe('status emails', () => {
  it('builds a bilingual email with the order and escapes product names', () => {
    const m = buildStatusEmail('shipped', order, customer);
    expect(m.subject).toBe('আপনার অর্ডার পাঠানো হয়েছে · Ring Hut #RHTEST123');
    expect(m.html).toContain('অর্ডার পাঠানো হয়েছে');
    expect(m.html).toContain('অর্ডার নম্বর: #RHTEST123');
    expect(m.html).toContain('ডেলিভারির ঠিকানা');
    expect(m.html).toContain('কুরিয়ারে পাঠানো হয়েছে');
    expect(m.html).toContain('Onyx &lt;Ring&gt;');
    expect(m.html).not.toContain('<Ring>');
    expect(m.text).toContain('সর্বমোট (ক্যাশ অন ডেলিভারি): Tk 4,570');
  });

  it('explains an out of stock cancellation', () => {
    const m = buildStatusEmail('cancelled', order, customer, 'out_of_stock');
    expect(m.html).toContain('স্টক শেষ');
  });

  it('sends only when set up and the customer gave an email', async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO products (id, slug, title, status, in_stock) VALUES ('mp1','mail-ring','Mail Ring','active',1)"),
      db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES ('mv1','mp1','ML-22','22',300000,9)"),
    ]);
    const place = async (email?: string) => {
      const r = await createOrder(db, env, { customer: { ...customer, ...(email ? { email } : { email: undefined }) }, lines: [{ variantId: 'mv1', quantity: 1 }] }, `mail-${crypto.randomUUID()}`);
      if (r.status !== 'created') throw new Error('setup');
      return r.orderId;
    };
    const sent: Record<string, unknown>[] = [];
    const EMAIL = { send: async (m: Record<string, unknown>) => void sent.push(m) };
    const withEmail = await place('rafi@example.com');
    const without = await place();

    expect(await sendOrderEmail({ CUSTOMER_DATA_KEY: env.CUSTOMER_DATA_KEY }, db, withEmail, 'placed')).toBe('not_configured');
    expect(await sendOrderEmail({ EMAIL, CUSTOMER_DATA_KEY: env.CUSTOMER_DATA_KEY }, db, without, 'placed')).toBe('no_email');
    expect(await sendOrderEmail({ EMAIL, CUSTOMER_DATA_KEY: env.CUSTOMER_DATA_KEY }, db, withEmail, 'confirmed')).toBe('sent');
    expect(sent[0]).toMatchObject({ to: 'rafi@example.com', replyTo: 'ringhut9@gmail.com' });
    expect(String(sent[0]!.subject)).toContain('আপনার অর্ডার কনফার্ম হয়েছে');

    const failing = { send: async () => { throw new Error('down'); } };
    expect(await sendOrderEmail({ EMAIL: failing, CUSTOMER_DATA_KEY: env.CUSTOMER_DATA_KEY }, db, withEmail, 'delivered')).toBe('failed');
  });
});
