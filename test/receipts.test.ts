import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CheckoutRequest } from '../src/domain/checkout';
import { createOrder, transitionOrder } from '../src/server/orders';
import {
  clearInvoiceEdit, getInvoiceEdit, getSalesInvoice, invoiceNumber, listSalesInvoices, parseInvoiceDoc,
  parseTakaToMinor, recordSalesPayment, saveInvoiceEdit,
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
    db.prepare('DELETE FROM invoice_edits'),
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
    db.prepare('DROP TRIGGER IF EXISTS order_manual_lines_no_delete'),
    db.prepare('DELETE FROM order_manual_lines'),
    db.prepare("CREATE TRIGGER order_manual_lines_no_delete BEFORE DELETE ON order_manual_lines BEGIN SELECT RAISE(ABORT,'order_lines_immutable'); END"),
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

  it('sells an item that is not on the website: no stock used, total from server, one invoice', async () => {
    const opts = { source:'direct' as const, actor:'admin@shop.test', origin:'walk_in' as const, confirmImmediately:true,
      manualLines:[{ title:'Old silver chain', size:null, quantity:2, unitPriceMinor:150000 }] };
    const onlyManual = { customer, lines: [] };
    const a = await createOrder(db, env, onlyManual, key(20), opts);
    expect(a.status).toBe('created');
    expect((await createOrder(db, env, onlyManual, key(20), opts)).status).toBe('replayed');
    expect(await invoices()).toBe(1);
    expect(await stock()).toBe(5);
    const inv = (await listSalesInvoices(db,'offline'))[0]!;
    expect(inv.totalMinor).toBe(300000 + 7000); // 2 x Tk 1500 plus Dhaka delivery (Tk 70)
    const row = await db.prepare("SELECT title, quantity, line_total_minor AS t FROM all_order_lines WHERE order_id=?")
      .bind(a.status === 'created' ? a.orderId : '').first<{ title: string; quantity: number; t: number }>();
    expect(row).toMatchObject({ title:'Old silver chain', quantity:2, t:300000 });
  });

  it('mixes a listed ring with a manual item and rejects manual items on website orders', async () => {
    const opts = { source:'direct' as const, actor:'admin@shop.test', origin:'phone' as const, confirmImmediately:true,
      manualLines:[{ title:'Custom pendant', size:'M', quantity:1, unitPriceMinor:50000 }] };
    const a = await createOrder(db, env, request(), key(21), opts);
    expect(a.status).toBe('created');
    expect(await stock()).toBe(4);
    expect((await listSalesInvoices(db,'offline'))[0]!.totalMinor).toBe(300000 + 50000 + 7000);
    await expect(createOrder(db, env, request(), key(22), { manualLines: opts.manualLines })).rejects.toThrow('invalid_manual_order');
    await expect(createOrder(db, env, request(), key(23), { ...opts, manualLines:[{ title:'x', size:null, quantity:1, unitPriceMinor:0 }] }))
      .rejects.toThrow('invalid_manual_order');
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

  it('parses taka exactly without float rounding', () => {
    expect(parseTakaToMinor('1799')).toBe(179900);
    expect(parseTakaToMinor('1799.05')).toBe(179905);
    expect(parseTakaToMinor('1.001')).toBeNull();
    expect(parseTakaToMinor('-100')).toBeNull();
    expect(parseTakaToMinor('0')).toBeNull();
  });

  it('numbers invoices from RH540, continuing the old shop', () => {
    expect(invoiceNumber(1)).toBe('RH540');
    expect(invoiceNumber(5)).toBe('RH544');
    expect(() => invoiceNumber(0)).toThrow();
  });

  const fields = {
    address: 'Shop', website: 'www.ringhutbd.com', orderDate: '12.11.2026', invoiceDate: '12.11.2026',
    invoiceNo: 'RH544', orderNo: 'RHX', customerName: 'Buyer', customerPhone: '+880', customerAddress: 'Dhaka', signature: 'Signature',
  };
  const doc = {
    fields,
    lines: [{ description: 'Ring', size: '10', weight: '6.25 g', qty: '01', amount: '4,990' }],
    totals: [{ label: 'Total', value: '4,990' }],
    notes: ['No refunds at **50%** off.', ''],
  };

  it('validates invoice editor input', () => {
    expect(parseInvoiceDoc(JSON.stringify(doc))).toEqual({ ...doc, notes: ['No refunds at **50%** off.'] });
    expect(parseInvoiceDoc('not json')).toBeNull();
    expect(parseInvoiceDoc({ ...doc, lines: [{ description: 1 }] })).toBeNull();
    expect(parseInvoiceDoc({ ...doc, totals: Array(31).fill({ label: 'a', value: '1' }) })).toBeNull();
    expect(parseInvoiceDoc({ ...doc, fields: { ...fields, extra: 'x' } })!.fields).not.toHaveProperty('extra');
    expect(parseInvoiceDoc({ ...doc, fields: { ...fields, customerName: 'A\u0000B' } })!.fields.customerName).toBe('AB');
  });

  it('saves an invoice edit without touching the order or invoice total', async () => {
    const a = await createOrder(db, env, request(), key(8),
      {source:'direct',actor:'admin@shop.test',confirmImmediately:true});
    if (a.status !== 'created') throw new Error('order not created');
    const i = (await listSalesInvoices(db, 'offline'))[0]!;
    const parsed = parseInvoiceDoc(doc)!;
    await saveInvoiceEdit(db, i.sequence, parsed, 'admin@shop.test');
    await saveInvoiceEdit(db, i.sequence, { ...parsed, notes: ['Second'] }, 'admin@shop.test');
    expect((await getInvoiceEdit(db, i.sequence))!.doc.notes).toEqual(['Second']);
    expect(await getSalesInvoice(db, i.sequence)).toMatchObject({ totalMinor: i.totalMinor, netCollectedMinor: 0 });
    await clearInvoiceEdit(db, i.sequence);
    expect(await getInvoiceEdit(db, i.sequence)).toBeNull();
  });
});
