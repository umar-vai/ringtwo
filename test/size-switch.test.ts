import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { sizeRank, suggestUsSize } from '../src/domain/sizes';
import { addSizes, createProduct } from '../src/server/admin';
import { getDb, getProductBySlug } from '../src/server/catalog';
import { createOrder } from '../src/server/orders';
import { applySizeSwitch, checkDecision, ringsLeftToSwitch, RETIRE, sizeSwitchList } from '../src/server/size-switch';

const db = env.DB;
let pid = '';

// A ring listed the old way, straight in the database (the admin no longer
// lets anyone add Turkish sizes).
async function oldRing(sizes: Record<string, number>) {
  pid = await createProduct(db, `Old Ring ${crypto.randomUUID().slice(0, 6)}`, 'desc', ['cat-onyx']);
  await db.batch([
    db.prepare("UPDATE products SET status = 'active' WHERE id = ?").bind(pid),
    ...Object.entries(sizes).map(([size, stock], i) =>
      db
        .prepare('INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock, position) VALUES (?, ?, ?, ?, 500000, ?, ?)')
        .bind(`${pid}-${size}`, pid, `SKU-${pid}-${size}`, size, stock, i),
    ),
  ]);
}
const variants = async () =>
  (
    await db
      .prepare('SELECT ring_size AS size, stock, retired FROM variants WHERE product_id = ? ORDER BY retired, position')
      .bind(pid)
      .all<{ size: string; stock: number; retired: number }>()
  ).results;

describe('size chart hints', () => {
  it('suggests a whole US size only when the chart says so', () => {
    expect(suggestUsSize('17')).toBe('US 8');
    expect(suggestUsSize('22')).toBe('US 10');
    expect(suggestUsSize('23')).toBe('US 10');
    expect(suggestUsSize('30')).toBe('US 13');
    expect(suggestUsSize('21')).toBeNull(); // US 9.5: someone measures it
    expect(suggestUsSize('14')).toBeNull(); // not on the chart
  });

  it('sorts US sizes first, smallest first', () => {
    expect(['22', 'Free Size', 'US 12', 'US 7'].sort((a, b) => sizeRank(a) - sizeRank(b))).toEqual(['US 7', 'US 12', 'Free Size', '22']);
  });

  it('checks each choice', () => {
    expect(checkDecision({ variantId: 'x', target: 'US 10', stock: 2 })).toBeNull();
    expect(checkDecision({ variantId: 'x', target: RETIRE, stock: 0 })).toBeNull();
    expect(checkDecision({ variantId: 'x', target: 'US 9.5', stock: 1 })).toMatch(/US size/);
    expect(checkDecision({ variantId: 'x', target: '22', stock: 1 })).toMatch(/US size/);
    expect(checkDecision({ variantId: 'x', target: 'US 9', stock: -1 })).toMatch(/whole number/);
    expect(checkDecision({ variantId: 'x', target: RETIRE, stock: 2 })).toMatch(/cannot have stock/);
  });
});

describe('switching a ring to US sizes', () => {
  beforeEach(() => oldRing({ '21': 1, '22': 2, '23': 1, '26': 0 }));

  it('lists the ring with chart hints', async () => {
    const ring = (await sizeSwitchList(db)).find((p) => p.productId === pid)!;
    expect(ring.sizes.map((s) => [s.size, s.suggestion])).toEqual([
      ['21', null],
      ['22', 'US 10'],
      ['23', 'US 10'],
      ['26', null],
    ]);
  });

  it('the reminder counts only rings with stock left in an old size', async () => {
    const before = await ringsLeftToSwitch(db);
    await db.prepare('UPDATE variants SET stock = 0 WHERE product_id = ?').bind(pid).run();
    expect(await ringsLeftToSwitch(db)).toBe(before - 1);
  });

  it('renames, merges sizes that land on the same US size, and retires the rest', async () => {
    const moved = await applySizeSwitch(db, 'staff@test', [
      { variantId: `${pid}-21`, target: 'US 9', stock: 1 },
      { variantId: `${pid}-22`, target: 'US 10', stock: 2 },
      { variantId: `${pid}-23`, target: 'US 10', stock: 1 },
      { variantId: `${pid}-26`, target: RETIRE, stock: 0 },
    ]);
    expect(moved).toBe(1);
    expect(await variants()).toEqual([
      { size: 'US 9', stock: 1, retired: 0 },
      { size: 'US 10', stock: 3, retired: 0 },
      { size: '23', stock: 0, retired: 1 },
      { size: '26', stock: 0, retired: 1 },
    ]);
    // Moved rings leave the list, and the shop shows only the US sizes.
    expect((await sizeSwitchList(db)).some((p) => p.productId === pid)).toBe(false);
    const slug = (await db.prepare('SELECT slug FROM products WHERE id = ?').bind(pid).first<{ slug: string }>())!.slug;
    const page = await getProductBySlug(getDb(db), slug);
    expect(page!.variants.map((v) => v.ringSize)).toEqual(['US 9', 'US 10']);
  });

  it('adds counted rings to a US size the ring already has', async () => {
    await addSizes(db, pid, ['US 10'], 500000);
    await db.prepare("UPDATE variants SET stock = 4 WHERE product_id = ? AND ring_size = 'US 10'").bind(pid).run();
    await applySizeSwitch(db, 'staff@test', [{ variantId: `${pid}-22`, target: 'US 10', stock: 2 }]);
    const rows = await variants();
    expect(rows.find((r) => r.size === 'US 10')).toEqual({ size: 'US 10', stock: 6, retired: 0 });
    expect(rows.find((r) => r.size === '22')).toEqual({ size: '22', stock: 0, retired: 1 });
  });

  it('keeps old orders with the size they were sold in', async () => {
    const order = await createOrder(
      db,
      env,
      { customer: { name: 'Old Buyer', phone: '+8801712345670', districtCode: 'BD-13', address: 'Somewhere 123', note: '' }, lines: [{ variantId: `${pid}-23`, quantity: 1 }] },
      `switch-test-${crypto.randomUUID().slice(0, 8)}`,
    );
    expect(order.status).toBe('created');
    await applySizeSwitch(db, 'staff@test', [
      { variantId: `${pid}-22`, target: 'US 10', stock: 2 },
      { variantId: `${pid}-23`, target: 'US 10', stock: 0 },
    ]);
    const line = await db.prepare('SELECT ring_size AS size FROM order_lines WHERE variant_id = ?').bind(`${pid}-23`).first();
    expect(line).toEqual({ size: '23' });
  });

  it('a retired size cannot be bought, and the product summary ignores it', async () => {
    await applySizeSwitch(db, 'staff@test', [
      { variantId: `${pid}-21`, target: RETIRE, stock: 0 },
      { variantId: `${pid}-22`, target: RETIRE, stock: 0 },
      { variantId: `${pid}-23`, target: RETIRE, stock: 0 },
      { variantId: `${pid}-26`, target: RETIRE, stock: 0 },
    ]);
    const p = await db.prepare('SELECT in_stock AS s FROM products WHERE id = ?').bind(pid).first();
    expect(p).toEqual({ s: 0 });
    const order = await createOrder(
      db,
      env,
      { customer: { name: 'Late Buyer', phone: '+8801712345671', districtCode: 'BD-13', address: 'Somewhere 123', note: '' }, lines: [{ variantId: `${pid}-22`, quantity: 1 }] },
      `switch-test-${crypto.randomUUID().slice(0, 8)}`,
    );
    expect(order.status).not.toBe('created');
  });
});
