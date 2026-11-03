import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addImage, addSizes, createProduct, deleteImage, deleteSize, isSizeLabel, moveImage } from '../src/server/admin';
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

  it('accepts whole US sizes 7 to 13 and Free Size only', () => {
    for (const ok of ['US 7', 'US 10', 'US 13', 'Free Size', 'One size']) expect(isSizeLabel(ok)).toBe(true);
    for (const bad of ['', '7', '22', 'US 10.5', 'US 6', 'US 14', 'size 20', '<b>', 'US']) expect(isSizeLabel(bad)).toBe(false);
  });

  it('keeps sizes that have orders, deletes others', async () => {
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
    expect(await deleteSize(db, pid, v20!.id)).toBe(false);
    expect(await deleteSize(db, pid, v22!.id)).toBe(true);
  });

  it('orders photos and reports unused files on delete', async () => {
    await addImage(db, pid, `products/${pid}-a`, 1200, 1500, 'a');
    await addImage(db, pid, `products/${pid}-b`, 1200, 1500, 'b');
    const ids = async () =>
      (await db.prepare('SELECT id, r2_key AS k FROM product_images WHERE product_id = ? ORDER BY position').bind(pid).all<{ id: string; k: string }>()).results;
    const before = await ids();
    await moveImage(db, pid, before[1]!.id, -1);
    expect((await ids()).map((r) => r.k)).toEqual([`products/${pid}-b`, `products/${pid}-a`]);
    expect(await deleteImage(db, pid, before[0]!.id)).toBe(`products/${pid}-a`);
    expect((await ids()).length).toBe(1);
  });
});
