import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { dashboard, kpis, rangeForDates } from '../src/server/dashboard';

const db = env.DB;

// The dashboard reads lines and repeat customers straight from the tables
// (fast at 100k orders). These tests check it gives the same numbers as the
// plain all_orders / all_order_lines views, across new, staff and old shop orders.
describe('dashboard queries match the views', () => {
  it('items, repeat customers, top rings and sizes', async () => {
    const cols = 'id, reference, status, source, subtotal_minor, shipping_minor, total_minor, shipping_zone, district_code, customer_cipher, phone_hash, created_at, updated_at';
    const order = (id: string, status: string, source: string, phone: string, at: string, total = 300000) =>
      db.prepare(`INSERT INTO orders (${cols}) VALUES (?, ?, ?, ?, ?, 0, ?, 'inside-dhaka', 'BD-13', 'x', ?, ?, ?)`).bind(id, 'R-' + id, status, source, total, total, phone, at, at);
    const line = (orderId: string, variant: string, qty: number) =>
      db.prepare(`INSERT INTO order_lines (order_id, line_no, variant_id, sku, title, ring_size, quantity, unit_price_minor, line_total_minor)
                  SELECT ?, 1, v.id, v.sku, p.title, v.ring_size, ?, v.price_minor, ? * v.price_minor FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`)
        .bind(orderId, qty, qty, variant);
    const legacy = (woo: number, status: string, phone: string | null, at: string) =>
      db.prepare(`INSERT INTO legacy_orders (woo_id, number, status, total_minor, customer_cipher, phone_hash, created_at) VALUES (?, ?, ?, 400000, 'x', ?, ?)`).bind(woo, String(woo), status, phone, at);
    const legacyLine = (woo: number, title: string, size: string, qty: number) =>
      db.prepare('INSERT INTO legacy_order_lines (woo_id, line_no, title, ring_size, quantity, line_total_minor) VALUES (?, 1, ?, ?, ?, ?)').bind(woo, title, size, qty, qty * 400000);

    await db.batch([
      db.prepare("INSERT INTO products (id, slug, title, status, in_stock) VALUES ('dq1','dq-ring','DQ Ring','active',1)"),
      db.prepare("INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock, position) VALUES ('dq1a','dq1','DQ-7','US 7',300000,50,0), ('dq1b','dq1','DQ-8','US 8',300000,50,1)"),
      // A: earlier delivered order, then one in November: repeat.
      order('a0', 'delivered', 'website', 'phA', '2026-10-01T10:00:00Z'), line('a0', 'dq1a', 1),
      order('a1', 'confirmed', 'website', 'phA', '2026-11-05T10:00:00Z'), line('a1', 'dq1a', 2),
      // B: old shop order before, website order in November: repeat through the old shop.
      legacy(1, 'completed', 'phB', '2026-08-01T10:00:00Z'), legacyLine(1, 'Old Ring', '21', 1),
      order('b1', 'pending', 'website', 'phB', '2026-11-06T10:00:00Z'), line('b1', 'dq1b', 1),
      // C: only one order: not repeat.
      order('c1', 'confirmed', 'website', 'phC', '2026-11-10T10:00:00Z'), line('c1', 'dq1b', 3),
      // D: old shop order in November, earlier website order was cancelled: not repeat.
      order('d0', 'cancelled', 'website', 'phD', '2026-10-02T10:00:00Z'), line('d0', 'dq1a', 1),
      legacy(2, 'processing', 'phD', '2026-11-12T10:00:00Z'), legacyLine(2, 'Old Ring', '21', 2),
      // E: old shop order in November, earlier old shop order refunded: not repeat.
      legacy(3, 'refunded', 'phE', '2026-09-01T10:00:00Z'), legacyLine(3, 'Old Ring', '22', 1),
      legacy(4, 'on-hold', 'phE', '2026-11-13T10:00:00Z'), legacyLine(4, 'Old Ring', '22', 1),
      // F: old shop order in November after an earlier completed one: repeat. G: no phone at all.
      legacy(5, 'completed', 'phF', '2026-07-01T10:00:00Z'), legacyLine(5, 'Old Ring', '21', 1),
      legacy(6, 'completed', 'phF', '2026-11-14T10:00:00Z'), legacyLine(6, 'Old Ring', '21', 1),
      legacy(7, 'completed', null, '2026-11-15T10:00:00Z'), legacyLine(7, 'Old Ring', '23', 4),
      // A cancelled November order and a cancelled old shop order never count.
      order('x1', 'cancelled', 'website', 'phX', '2026-11-16T10:00:00Z'), line('x1', 'dq1a', 5),
      legacy(8, 'cancelled', 'phX', '2026-11-16T10:00:00Z'), legacyLine(8, 'Old Ring', '21', 9),
      // A staff sale with an item that is not on the website.
      order('s1', 'confirmed', 'direct', 'phS', '2026-11-17T10:00:00Z'),
      db.prepare("INSERT INTO order_manual_lines (order_id, line_no, title, ring_size, quantity, unit_price_minor, line_total_minor) VALUES ('s1', 1, 'Shop only ring', 'US 9', 2, 150000, 300000)"),
    ]);

    const range = rangeForDates('2026-11-01', '2026-11-30', new Date('2026-12-14T00:00:00Z'))!;
    const { from, to } = range.current;
    const BOOKED = "o.status NOT IN ('cancelled','returned')";

    const items = await db
      .prepare(`SELECT COALESCE(SUM(l.quantity), 0) AS n FROM all_order_lines l JOIN all_orders o ON o.id = l.order_id WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2`)
      .bind(from, to).first<{ n: number }>();
    const repeat = await db
      .prepare(`SELECT COUNT(DISTINCT o.phone_hash) AS n FROM all_orders o WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2
                AND EXISTS (SELECT 1 FROM all_orders p WHERE p.phone_hash = o.phone_hash AND p.created_at < o.created_at AND p.status NOT IN ('cancelled','returned'))`)
      .bind(from, to).first<{ n: number }>();
    const top = await db
      .prepare(`SELECT l.title, SUM(l.quantity) AS qty, SUM(l.line_total_minor) AS revenue FROM all_order_lines l JOIN all_orders o ON o.id = l.order_id
                WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2 GROUP BY l.title ORDER BY qty DESC, revenue DESC LIMIT 8`)
      .bind(from, to).all();
    const sizes = await db
      .prepare(`SELECT COALESCE(l.ring_size, 'One size') AS size, SUM(l.quantity) AS qty FROM all_order_lines l JOIN all_orders o ON o.id = l.order_id
                WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2 GROUP BY size ORDER BY qty DESC LIMIT 40`)
      .bind(from, to).all();

    // Sanity: the data really has repeat customers (A, B, F) and the odd lines.
    expect(repeat!.n).toBe(3);
    expect(items!.n).toBeGreaterThan(10);

    const k = await kpis(db, range.current);
    expect(k.items).toBe(items!.n);
    expect(k.repeatCustomers).toBe(repeat!.n);

    const d = await dashboard(db, range);
    expect(d.topProducts).toEqual(top.results);
    // Same sizes and counts; ties may list in a different order.
    const bySize = (rows: { size: string; qty: number }[]) => Object.fromEntries(rows.map((r) => [r.size, r.qty]));
    expect(bySize(d.sizes)).toEqual(bySize(sizes.results as { size: string; qty: number }[]));
  });
});
