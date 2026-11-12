import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CheckoutRequest } from '../src/domain/checkout';
import { createOrder, transitionOrder } from '../src/server/orders';
import {
  getSalesInvoice, invoiceNumber, listSalesInvoices, parseTakaToMinor, recordSalesPayment,
} from '../src/server/receipts';

const db = env.DB;
const customer = {
  name: 'Test Buyer', phone: '+8801712345678', districtCode: 'BD-13' as const,
  address: 'Test house Road 1', note: '',
};
const request = (variantId = 'v1'): CheckoutRequest => ({
  customer, lines: [{ variantId, quantity: 1 }],
});
const key = (n: number) => 'receipt-test-key-' + String(n).padStart(10,'0');

beforeEach(async () => {
  await db.batch([
    db.prepare('DROP TRIGGER IF EXISTS sales_payment_no_delete'),
    db.prepare('DROP TRIGGER IF EXISTS sales_origin_no_delete'),
    db.prepare('DROP TRIGGER IF EXISTS sales_invoices_no_delete'),
    db.prepare('DELETE FROM sales_payment_events'),
    db.prepare('DELETE FROM sales_order_origins'),
    db.prepare('DELETE FROM sales_invoices'),
    db.prepare("CREATE TRIGGER sales_payment_no_delete BEFORE DELETE ON sales_payment_events BEGIN SELECT RAISE(ABORT,'payment_event_immutable'); END"),
    db.prepare("CREATE TRIGGER sales_origin_no_delete BEFORE DELETE ON sales_order_origins BEGIN SELECT RAISE(ABORT,'sales_origin_immutable'); END"),
    db.prepare("CREATE TRIGGER sales_invoices_no_delete BEFORE DELETE ON sales_invoices BEGIN SELECT RAISE(ABORT,'sales_invoice_immutable'); END"),
    db.prepare('DELETE FROM stock_movements'),
    db.prepare('DELETE FROM order_events'),
    db.prepare('DELETE FROM order_requests'),
    db.prepare('DROP TRIGGER IF EXISTS order_lines_no_delete'),
    db.prepare('DELETE FROM order_lines'),
    db.prepare('DELETE FROM orders'),
    db.prepare('DELETE FROM variants'),
    db.prepare('DELETE FROM products'),
    db.prepare("CREATE TRIGGER order_lines_no_delete BEFORE DELETE ON order_lines BEGIN SELECT RAISE(ABORT,'order_lines_immutable'); END"),
    db.prepare("INSERT INTO products(id,slug,title,status,in_stock) VALUES('p1','receipt-ring','Receipt ring','active',1)"),
    db.prepare("INSERT INTO variants(id,product_id,sku,ring_size,price_minor,stock) VALUES('v1','p1','R-1','US 9',300000,5)"),
  ]);
});

const stock = async () =>
  (await db.prepare("SELECT stock FROM variants WHERE id='v1'").first<{ stock: number }>())!.stock;
const invoices = async () =>
  (await db.prepare('SELECT COUNT(*) AS n FROM sales_invoices').first<{ n: number }>())!.n;

describe('confirmed-sale receipts', () => {
  it('website pending creates no invoice, confirmation mints one, retries do not duplicate', async () => {
    const r = await createOrder(db, env, request(), key(1));
    expect(r.status).toBe('created');
    if (r.status !== 'created') return;
    expect(await invoices()).toBe(0);
    expect(await stock()).toBe(4);
    expect(await transitionOrder(db, r.orderId, 'pending', 'confirmed', 0, 'staff')).toEqual({ status: 'ok' });
    expect(await transitionOrder(db, r.orderId, 'pending', 'confirmed', 0, 'staff')).toEqual({ status: 'stale' });
    expect(await invoices()).toBe(1);
    expect(await stock()).toBe(4);
    const i = (await listSalesInvoices(db, 'website'))[0]!;
    expect(i).toMatchObject({ source:'website', paymentStatus:'unpaid', netCollectedMinor:0, totalMinor:307000 });
    expect(invoiceNumber(i.sequence)).toBe(i.invoiceNumber);
    expect(await getSalesInvoice(db,i.sequence)).toMatchObject({orderId:r.orderId});
  });

  it('manual phone sale confirms and deducts stock atomically, with actual sale total', async () => {
    const opts = { source:'direct' as const, actor:'admin@shop.test', origin:'phone' as const,
      confirmImmediately:true, saleTotalMinor:289900 };
    const a = await createOrder(db, env, request(), key(2), opts);
    expect(a.status).toBe('created');
    const b = await createOrder(db, env, request(), key(2), opts);
    expect(b.status).toBe('replayed');
    expect(await invoices()).toBe(1);
    expect(await stock()).toBe(4);
    const receipt = (await listSalesInvoices(db,'offline'))[0]!;
    expect(receipt).toMatchObject({status:'confirmed',channel:'phone',totalMinor:289900,paymentStatus:'unpaid'});
    const discount = await db.prepare('SELECT discount_minor AS d FROM orders WHERE id=?')
      .bind(a.status === 'created' ? a.orderId : '').first<{ d: number }>();
    expect(discount?.d).toBe(17100);
  });

  it('walk-in and WhatsApp invoices share one sequence without reuse', async () => {
    const a = await createOrder(db, env, request(), key(3),
      {source:'direct',actor:'admin@shop.test',origin:'walk_in',confirmImmediately:true});
    const b = await createOrder(db, env, request(), key(4),
      {source:'whatsapp',actor:'admin@shop.test',confirmImmediately:true});
    expect(a.status).toBe('created');
    expect(b.status).toBe('created');
    const rows = await listSalesInvoices(db,'offline');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.sequence).toBe(rows[1]!.sequence+1);
    expect(new Set(rows.map(x=>x.invoiceNumber)).size).toBe(2);
    expect(new Set(rows.map(x=>x.channel))).toEqual(new Set(['walk_in','whatsapp']));
    expect(await stock()).toBe(3);
  });

  it('cannot confirm an empty uncommitted order and cannot tamper with issued invoice', async () => {
    await db.prepare(
      "INSERT INTO orders(id,reference,subtotal_minor,shipping_minor,total_minor,shipping_zone,district_code,customer_cipher,phone_hash) VALUES('empty','RHEMPTY',1,0,1,'inside-dhaka','BD-13','x','y')",
    ).run();
    await db.prepare(
      "INSERT INTO order_events(id,order_id,from_status,to_status,actor) VALUES('ev','empty','pending','confirmed','admin')",
    ).run();
    await expect(db.prepare("UPDATE orders SET status='confirmed' WHERE id='empty'").run())
      .rejects.toThrow(/confirmed_order_missing_lines/);
    const a = await createOrder(db, env, request(), key(5),
      {source:'messenger',actor:'admin@shop.test',confirmImmediately:true});
    expect(a.status).toBe('created');
    const i = (await listSalesInvoices(db,'offline'))[0]!;
    await expect(db.prepare('DELETE FROM sales_invoices WHERE sequence=?').bind(i.sequence).run())
      .rejects.toThrow(/sales_invoice_immutable/);
    await expect(db.prepare('UPDATE sales_invoices SET total_minor=1 WHERE sequence=?').bind(i.sequence).run())
      .rejects.toThrow(/sales_invoice_immutable/);
  });

  it('collects, partially collects and refunds only verified amounts, never by confirmation', async () => {
    await createOrder(db, env, request(), key(6),
      {source:'direct',actor:'admin@shop.test',origin:'walk_in',confirmImmediately:true});
    const i = (await listSalesInvoices(db,'offline'))[0]!;
    const base = {sequence:i.sequence,method:'cash' as const, actor:'admin@shop.test'};
    expect(await recordSalesPayment(db,{...base,operationKey:key(61),kind:'collected',amountMinor:100000})).toBe('recorded');
    expect(await recordSalesPayment(db,{...base,operationKey:key(61),kind:'collected',amountMinor:100000})).toBe('replayed');
    expect(await recordSalesPayment(db,{...base,operationKey:key(61),kind:'collected',amountMinor:200000})).toBe('conflict');
    expect((await getSalesInvoice(db,i.sequence))!.paymentStatus).toBe('partially_paid');
    expect(await recordSalesPayment(db,{...base,operationKey:key(62),kind:'collected',amountMinor:250000})).toBe('unavailable');
    expect(await recordSalesPayment(db,{...base,operationKey:key(63),kind:'refunded',amountMinor:100001})).toBe('unavailable');
    expect(await recordSalesPayment(db,{...base,operationKey:key(64),kind:'collected',amountMinor:207000})).toBe('recorded');
    expect((await getSalesInvoice(db,i.sequence))!.paymentStatus).toBe('paid');
    expect(await recordSalesPayment(db,{...base,operationKey:key(65),kind:'refunded',amountMinor:50000})).toBe('recorded');
    expect((await getSalesInvoice(db,i.sequence))!.netCollectedMinor).toBe(257000);
    expect((await getSalesInvoice(db,i.sequence))!.paymentStatus).toBe('partially_paid');
  });

  it('keeps invoice after cancellation but excludes it from active sales', async () => {
    const a = await createOrder(db, env, request(), key(7),
      {source:'direct',actor:'admin@shop.test',confirmImmediately:true});
    if (a.status !== 'created') return;
    expect(await transitionOrder(db,a.orderId,'confirmed','cancelled',1,'admin')).toEqual({status:'ok'});
    expect(await invoices()).toBe(1);
    expect(await stock()).toBe(5);
  });

  it('offline sale records money received in the same atomic batch, once', async () => {
    const opts = { source:'direct' as const, actor:'admin@shop.test', origin:'walk_in' as const,
      confirmImmediately:true, saleTotalMinor:290000, paymentNow:{ amountMinor:290000, method:'cash' as const } };
    expect((await createOrder(db, env, request(), key(8), opts)).status).toBe('created');
    expect((await createOrder(db, env, request(), key(8), opts)).status).toBe('replayed');
    const i = (await listSalesInvoices(db,'offline'))[0]!;
    expect(i).toMatchObject({ paymentStatus:'paid', netCollectedMinor:290000 });
    expect(await stock()).toBe(4);
    expect(await listSalesInvoices(db,'offline',1,'',  'unpaid')).toHaveLength(0);
    expect(await listSalesInvoices(db,'offline',1,String(i.sequence),'paid')).toHaveLength(1);
  });

  it('refuses more money received than the sale total and leaves no order or stock change', async () => {
    const r = await createOrder(db, env, request(), key(9), { source:'direct', actor:'a@shop.test', origin:'phone',
      confirmImmediately:true, paymentNow:{ amountMinor:999999999, method:'cash' } });
    expect(r.status).toBe('invalid_total');
    expect(await stock()).toBe(5);
    expect(await invoices()).toBe(0);
  });

  it('parses taka exactly without float rounding', () => {
    expect(parseTakaToMinor('1799')).toBe(179900);
    expect(parseTakaToMinor('1799.05')).toBe(179905);
    expect(parseTakaToMinor('1.001')).toBeNull();
    expect(parseTakaToMinor('-100')).toBeNull();
    expect(parseTakaToMinor('0')).toBeNull();
  });
});
