import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { listOrders, listProductsAdmin } from '../src/server/admin';
import { applyStockCounts, checkStockCsv, parseCsv, stockCsv, stockSheet, stockSheetTotals, stockSizes } from '../src/server/stock';
import { createOrder } from '../src/server/orders';

const db = env.DB;
const stockOf = async (id: string) => (await db.prepare('SELECT stock FROM variants WHERE id = ?').bind(id).first<{ stock: number }>())!.stock;
const inStock = async (id: string) => (await db.prepare('SELECT in_stock FROM products WHERE id = ?').bind(id).first<{ in_stock: number }>())!.in_stock;

beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO products (id, slug, title, status, in_stock) VALUES ('sp1','stock-ring','Stock Test Ring','active',1)"),
    db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock, position) VALUES ('sv1','sp1','ST-US7','US 7',300000,4,0)"),
    db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock, position) VALUES ('sv2','sp1','ST-US8','US 8',300000,0,1)"),
  ]);
});

describe('batch stock', () => {
  it('reads CSV with quotes, a BOM and semicolons', () => {
    expect(parseCsv('﻿sku,product,stock\r\nA-1,"Ring, ""gold""",3\r\n\r\n')).toEqual([['sku', 'product', 'stock'], ['A-1', 'Ring, "gold"', '3']]);
    expect(parseCsv('sku;stock\nA-1;5\n')).toEqual([['sku', 'stock'], ['A-1', '5']]);
  });

  it('downloads a file that uploads back with no changes', async () => {
    const csv = stockCsv(await stockSheet(db));
    expect(csv).toContain('ST-US7,Stock Test Ring,US 7,4');
    const check = await checkStockCsv(db, csv);
    expect(check.changes).toEqual([]);
    expect(check.problems).toEqual([]);
  });

  it('shows changes and problems before saving anything', async () => {
    const check = await checkStockCsv(db, 'SKU,Stock\nst-us7,6\nST-US8,-1\nNOPE,2\nST-US7,9\n');
    expect(check.changes).toEqual([{ variantId: 'sv1', sku: 'ST-US7', title: 'Stock Test Ring', size: 'US 7', from: 4, to: 6 }]);
    expect(check.problems).toHaveLength(3);
    expect(await stockOf('sv1')).toBe(4);
    expect((await checkStockCsv(db, 'name,qty\n')).problems[0]).toContain('"sku" column');
  });

  it('sets the counted number, logs it and refreshes in_stock', async () => {
    const r = await applyStockCounts(db, 'staff@example.com', [
      { variantId: 'sv1', from: 4, to: 0 },
      { variantId: 'sv2', from: 0, to: 0 },
    ]);
    expect(r).toEqual({ saved: 1, skipped: [] });
    expect(await stockOf('sv1')).toBe(0);
    expect(await inStock('sp1')).toBe(0);
    const log = await db.prepare("SELECT delta, actor FROM stock_movements WHERE variant_id = 'sv1' ORDER BY created_at DESC LIMIT 1").first();
    expect(log).toEqual({ delta: -4, actor: 'staff@example.com' });

    await applyStockCounts(db, 'staff@example.com', [{ variantId: 'sv2', from: 0, to: 3 }]);
    expect(await inStock('sp1')).toBe(1);
  });

  it('never overwrites a sale that happened in between', async () => {
    const before = await stockOf('sv2');
    const order = await createOrder(
      db,
      env,
      { customer: { name: 'Stock Race', phone: '+8801766666666', districtCode: 'BD-13', address: 'Mirpur', note: '' }, lines: [{ variantId: 'sv2', quantity: 1 }] },
      `stock-race-${crypto.randomUUID()}`,
    );
    expect(order.status).toBe('created');
    const r = await applyStockCounts(db, 'staff@example.com', [{ variantId: 'sv2', from: before, to: 10 }]);
    expect(r).toEqual({ saved: 0, skipped: ['ST-US8'] });
    expect(await stockOf('sv2')).toBe(before - 1);
    const logged = await db.prepare("SELECT COUNT(*) AS n FROM stock_movements WHERE variant_id = 'sv2' AND delta = ?").bind(10 - before).first<{ n: number }>();
    expect(logged!.n).toBe(0);
  });

  it('refuses negative or huge numbers', async () => {
    expect(await applyStockCounts(db, 's', [{ variantId: 'sv1', from: 0, to: -2 }, { variantId: 'sv1', from: 0, to: 5000 }])).toEqual({ saved: 0, skipped: [] });
  });

  it('searches and sorts the stock sheet', async () => {
    const rows = await stockSheet(db, { q: 'ST-US', sort: 'sku', dir: 'desc' });
    expect(rows.map((r) => r.sku)).toEqual(['ST-US8', 'ST-US7']);
    expect((await stockSheet(db, { q: 'Stock Test', only: 'zero' })).map((r) => r.sku)).toEqual(['ST-US7']);
    expect((await stockSheet(db, { q: 'Stock Test', size: 'US 8' })).map((r) => r.sku)).toEqual(['ST-US8']);
  });

  it('pages the stock sheet and counts the same sizes as the pages', async () => {
    const all = await stockSheet(db, { q: 'ST-US' });
    const totals = await stockSheetTotals(db, { q: 'ST-US' });
    expect(totals.sizes).toBe(all.length);
    expect(totals.rings).toBe(all.reduce((n, r) => n + r.stock, 0));
    const first = await stockSheet(db, { q: 'ST-US', limit: 1, offset: 0 });
    const second = await stockSheet(db, { q: 'ST-US', limit: 1, offset: 1 });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second[0]!.variantId).not.toBe(first[0]!.variantId);
    expect(first[0]!.variantId).toBe(all[0]!.variantId);
  });

  it('sorts sizes by number and lists them for the size picker', async () => {
    await db.prepare("INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock, position) VALUES ('sv3','sp1','ST-US10','US 10',300000,1,2)").run();
    expect((await stockSheet(db, { q: 'Stock Test', sort: 'size' })).map((r) => r.size)).toEqual(['US 7', 'US 8', 'US 10']);
    const sizes = await stockSizes(db);
    expect(sizes.indexOf('US 8')).toBeLessThan(sizes.indexOf('US 10'));
  });
});

describe('list search and sort', () => {
  it('finds products by SKU and sorts by price', async () => {
    expect((await listProductsAdmin(db, { q: 'ST-US8' })).map((p) => p.id)).toEqual(['sp1']);
    const byPrice = await listProductsAdmin(db, { sort: 'price', dir: 'asc' });
    const prices = byPrice.map((p) => p.minPriceMinor);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });

  it('filters orders by Dhaka day and district, and sorts by total', async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
    const { orders } = await listOrders(db, '', 1, { from: today, to: today, district: 'BD-13', sort: 'total', dir: 'asc' });
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.every((o) => o.districtCode === 'BD-13')).toBe(true);
    const totals = orders.map((o) => o.totalMinor);
    expect(totals).toEqual([...totals].sort((a, b) => a - b));
    const none = await listOrders(db, '', 1, { from: '2001-01-01', to: '2001-01-02' });
    expect(none.orders).toEqual([]);
    expect(none.counts).toEqual({});
  });
});

describe('bestsellers ranking', () => {
  it('ranks by units in recent orders and ignores cancelled ones', async () => {
    const { bestsellers, getDb } = await import('../src/server/catalog');
    const now = new Date().toISOString();
    const stmts: D1PreparedStatement[] = [];
    // bp1 sells 5, bp2 sells 4, bp3 sells 3, bp4 sells 2; bp5 sells 9 but all cancelled.
    const sales: [string, number, string][] = [['bp1', 5, 'confirmed'], ['bp2', 4, 'delivered'], ['bp3', 3, 'pending'], ['bp4', 2, 'shipped'], ['bp5', 9, 'cancelled']];
    for (const [id, qty, status] of sales) {
      stmts.push(
        db.prepare(`INSERT OR IGNORE INTO products (id, slug, title, status, in_stock) VALUES ('${id}','${id}-ring','${id} Ring','active',1)`),
        db.prepare(`INSERT OR IGNORE INTO variants (id, product_id, sku, ring_size, price_minor, stock, position) VALUES ('${id}v','${id}','${id.toUpperCase()}-1','US 7',100000,50,0)`),
        db.prepare(`INSERT INTO orders (id, reference, status, subtotal_minor, shipping_minor, total_minor, shipping_zone, district_code, customer_cipher, phone_hash, created_at, updated_at)
                    VALUES ('bo-${id}','BO-${id}','${status}',${qty * 100000},0,${qty * 100000},'inside-dhaka','BD-13','x','ph-${id}','${now}','${now}')`),
        db.prepare(`INSERT INTO order_lines (order_id, line_no, variant_id, sku, title, ring_size, quantity, unit_price_minor, line_total_minor)
                    VALUES ('bo-${id}',1,'${id}v','${id.toUpperCase()}-1','${id} Ring','US 7',${qty},100000,${qty * 100000})`),
      );
    }
    await db.batch(stmts);
    const { items, fromOrders } = await bestsellers(getDb(db), 8);
    expect(fromOrders).toBe(true);
    expect(items.map((i) => i.id).slice(0, 4)).toEqual(['bp1', 'bp2', 'bp3', 'bp4']);
    expect(items.map((i) => i.id)).not.toContain('bp5');
  });
});
