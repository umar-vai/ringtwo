import { normalizeUsSize } from '../src/domain/sizes';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addImage, addSizes, createProduct, deleteImage, deleteProduct, deleteSize, isSizeLabel, listProductsAdmin, reorderImages, reorderCategories, retireEmptyOldSizes } from '../src/server/admin';
import { createOrder } from '../src/server/orders';

const db = env.DB;
let pid = '';

beforeEach(async () => {
  pid = await createProduct(db, `Test Ring ${crypto.randomUUID().slice(0, 6)}`, 'desc', ['cat-onyx']);
});

describe('product management', () => {
  it('creates a draft with a slug and category', async () => {
    const p = await db.prepare('SELECT status, slug FROM products WHERE id = ?').bind(pid).first<{ status: string; slug: string }>();
    expect(p!.status).toBe('draft');
    expect(p!.slug).toMatch(/^test-ring-/);
    const c = await db.prepare('SELECT category_id AS c FROM product_categories WHERE product_id = ?').bind(pid).first();
    expect(c).toEqual({ c: 'cat-onyx' });
  });

  it('adds only new, valid sizes and updates the price summary', async () => {
    expect(await addSizes(db, pid, ['US 8', 'US 10', 'Free Size', '22'], 450000)).toBe(3);
    expect(await addSizes(db, pid, ['US 8', 'US 12'], 500000)).toBe(1);
    const n = await db.prepare('SELECT COUNT(*) AS n, MIN(stock) AS s FROM variants WHERE product_id = ?').bind(pid).first<{ n: number; s: number }>();
    expect(n).toEqual({ n: 4, s: 0 });
    const p = await db.prepare('SELECT min_price_minor AS mn, max_price_minor AS mx FROM products WHERE id = ?').bind(pid).first();
    expect(p).toEqual({ mn: 450000, mx: 500000 });
  });

  it('accepts US sizes 0 to 20 (whole or half), Free Size and One size only', () => {
    for (const ok of ['US 0', 'US 3', 'US 6', 'US 7', 'US 10', 'US 13', 'US 5.5', 'US 14', 'Free Size', 'One size']) expect(isSizeLabel(ok)).toBe(true);
    for (const bad of ['', '7', '22', 'US 10.3', 'US 21', 'US -1', 'US 05', 'size 20', '<b>', 'US']) expect(isSizeLabel(bad)).toBe(false);
  });

  it('turns typed sizes into labels', () => {
    expect(['5', 'us 5.5', 'US4', ' 14 ', '0'].map(normalizeUsSize)).toEqual(['US 5', 'US 5.5', 'US 4', 'US 14', 'US 0']);
    expect(['', 'abc', '5.3', '21', '-1', '5,5'].map(normalizeUsSize)).toEqual([null, null, null, null, null, null]);
  });

  it('keeps the order staff drag categories into, and ignores unknown ids', async () => {
    const order = async () => (await db.prepare('SELECT id FROM categories ORDER BY position').all<{ id: string }>()).results.map((r) => r.id);
    const before = await order();
    if (before.length < 2) return;
    const flipped = [...before].reverse();
    await reorderCategories(db, [...flipped, 'nope']);
    expect(await order()).toEqual(flipped);
  });

  it('deletes an unordered size and retires an ordered one, keeping the order', async () => {
    await addSizes(db, pid, ['US 9', 'US 10'], 300000);
    await db.batch([
      db.prepare("UPDATE products SET status = 'active' WHERE id = ?").bind(pid),
      db.prepare('UPDATE variants SET stock = 3 WHERE product_id = ?').bind(pid),
    ]);
    const [v20, v22] = (await db.prepare('SELECT id FROM variants WHERE product_id = ? ORDER BY position').bind(pid).all<{ id: string }>()).results;
    const order = await createOrder(
      db,
      env,
      { customer: { name: 'Manual Buyer', phone: '+8801712345678', districtCode: 'BD-13', address: 'Somewhere 123', note: '' }, lines: [{ variantId: v20!.id, quantity: 1 }] },
      `manual-test-${crypto.randomUUID().slice(0, 8)}`,
      { source: 'whatsapp', actor: 'staff@test' },
    );
    expect(order.status).toBe('created');
    const src = await db.prepare('SELECT source FROM orders WHERE reference = ?').bind('reference' in order ? order.reference : '').first();
    expect(src).toEqual({ source: 'whatsapp' });
    expect(await deleteSize(db, pid, v20!.id, 'staff@test')).toBe('retired');
    expect(await deleteSize(db, pid, v22!.id)).toBe('deleted');
    expect(await deleteSize(db, pid, v22!.id)).toBeNull();
    const left = await db.prepare('SELECT id, retired, stock FROM variants WHERE product_id = ?').bind(pid).all();
    expect(left.results).toEqual([{ id: v20!.id, retired: 1, stock: 0 }]);
    // The order still has its line and size.
    const line = await db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE variant_id = ?').bind(v20!.id).first();
    expect(line).toEqual({ n: 1 });
    const p = await db.prepare('SELECT in_stock AS s FROM products WHERE id = ?').bind(pid).first();
    expect(p).toEqual({ s: 0 });
  });

  it('deletes a product with no orders completely', async () => {
    await addSizes(db, pid, ['US 9', 'US 10'], 300000);
    await addImage(db, pid, `products/${pid}-a`, 1200, 1500, 'a');
    await db.prepare('UPDATE variants SET stock = 2 WHERE product_id = ?').bind(pid).run();
    const done = await deleteProduct(db, pid, 'staff@test');
    expect(done).toEqual({ result: 'deleted', imageKeys: [`products/${pid}-a`] });
    for (const t of ['products WHERE id', 'variants WHERE product_id', 'product_images WHERE product_id', 'product_categories WHERE product_id']) {
      expect(await db.prepare(`SELECT COUNT(*) AS n FROM ${t} = ?`).bind(pid).first()).toEqual({ n: 0 });
    }
    expect(await deleteProduct(db, pid)).toBeNull();
  });

  it('archives a product sold on this shop instead of deleting it, and hides it from the main list', async () => {
    await addSizes(db, pid, ['US 9'], 300000);
    await db.batch([
      db.prepare("UPDATE products SET status = 'active' WHERE id = ?").bind(pid),
      db.prepare('UPDATE variants SET stock = 3 WHERE product_id = ?').bind(pid),
    ]);
    const v = await db.prepare('SELECT id FROM variants WHERE product_id = ?').bind(pid).first<{ id: string }>();
    const order = await createOrder(
      db,
      env,
      { customer: { name: 'Buyer', phone: '+8801712345679', districtCode: 'BD-13', address: 'Somewhere 123', note: '' }, lines: [{ variantId: v!.id, quantity: 1 }] },
      `del-test-${crypto.randomUUID().slice(0, 8)}`,
    );
    expect(order.status).toBe('created');
    expect(await deleteProduct(db, pid, 'staff@test')).toEqual({ result: 'archived' });
    const p = await db.prepare('SELECT status, in_stock AS s FROM products WHERE id = ?').bind(pid).first();
    expect(p).toEqual({ status: 'archived', s: 0 });
    expect(await db.prepare('SELECT retired, stock FROM variants WHERE id = ?').bind(v!.id).first()).toEqual({ retired: 1, stock: 0 });
    expect((await listProductsAdmin(db, {})).some((x) => x.id === pid)).toBe(false);
    expect((await listProductsAdmin(db, { filter: 'archived' })).some((x) => x.id === pid)).toBe(true);
  });

  it('retires only empty old Turkish sizes in one go', async () => {
    await db.batch([
      db.prepare("INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES (?, ?, ?, '22', 100000, 0)").bind(`${pid}-22`, pid, `S-${pid}-22`),
      db.prepare("INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES (?, ?, ?, '24', 100000, 2)").bind(`${pid}-24`, pid, `S-${pid}-24`),
    ]);
    expect(await retireEmptyOldSizes(db)).toBeGreaterThanOrEqual(1);
    const rows = await db.prepare('SELECT ring_size AS s, retired FROM variants WHERE product_id = ? ORDER BY ring_size').bind(pid).all();
    expect(rows.results).toEqual([{ s: '22', retired: 1 }, { s: '24', retired: 0 }]);
  });

  it('orders photos and reports unused files on delete', async () => {
    await addImage(db, pid, `products/${pid}-a`, 1200, 1500, 'a');
    await addImage(db, pid, `products/${pid}-b`, 1200, 1500, 'b');
    const ids = async () =>
      (await db.prepare('SELECT id, r2_key AS k FROM product_images WHERE product_id = ? ORDER BY position').bind(pid).all<{ id: string; k: string }>()).results;
    const before = await ids();
    await reorderImages(db, pid, [before[1]!.id, before[0]!.id]);
    expect((await ids()).map((r) => r.k)).toEqual([`products/${pid}-b`, `products/${pid}-a`]);
    expect(await deleteImage(db, pid, before[0]!.id)).toBe(`products/${pid}-a`);
    expect((await ids()).length).toBe(1);
  });
});
