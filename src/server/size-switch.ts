import { isTurkishSize, sizeRank, suggestUsSize, US_SIZES } from '../domain/sizes';
import { summary } from './admin';

// One-time move from Turkish ring sizes to whole US sizes 7 to 13. Staff see
// every ring that still has Turkish sizes, choose the US size each one really
// is (pre-filled from the owner's chart when it is a whole size), count the
// stock, and save. Sizes that end on the same US size are merged and their
// stock added up. Sizes left behind are retired, never deleted, because past
// orders point at them; those orders keep the size they were sold with.

export type SwitchSize = { variantId: string; size: string; stock: number; suggestion: string | null };
export type SwitchProduct = {
  productId: string;
  title: string;
  status: string;
  image: string | null;
  /** US sizes the ring already has, with their stock. */
  usSizes: { size: string; stock: number }[];
  sizes: SwitchSize[];
};

/** Every ring that still has a Turkish size on sale, rings with stock first. */
export async function sizeSwitchList(db: D1Database): Promise<SwitchProduct[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id AS productId, p.title, p.status, v.id AS variantId, v.ring_size AS size, v.stock,
              (SELECT r2_key FROM product_images i WHERE i.product_id = p.id ORDER BY position LIMIT 1) AS image
       FROM variants v JOIN products p ON p.id = v.product_id
       WHERE v.retired = 0 AND p.status != 'archived'
         AND p.id IN (SELECT product_id FROM variants WHERE retired = 0 AND ring_size GLOB '[0-9][0-9]')
       ORDER BY p.title, v.position`,
    )
    .all<{ productId: string; title: string; status: string; variantId: string; size: string | null; stock: number; image: string | null }>();
  const byProduct = new Map<string, SwitchProduct>();
  for (const r of results) {
    const p = byProduct.get(r.productId) ?? { productId: r.productId, title: r.title, status: r.status, image: r.image, usSizes: [], sizes: [] };
    byProduct.set(r.productId, p);
    if (isTurkishSize(r.size)) p.sizes.push({ variantId: r.variantId, size: r.size!, stock: r.stock, suggestion: suggestUsSize(r.size!) });
    else if (r.size) p.usSizes.push({ size: r.size, stock: r.stock });
  }
  const stock = (p: SwitchProduct) => p.sizes.reduce((n, s) => n + s.stock, 0);
  return [...byProduct.values()].sort((a, b) => Number(stock(b) > 0) - Number(stock(a) > 0) || a.title.localeCompare(b.title));
}

/**
 * How many rings still have stock sitting in a Turkish size, for a reminder in
 * the admin. Old sizes with 0 stock are left over after the switch and need no
 * action, so they do not count.
 */
export async function ringsLeftToSwitch(db: D1Database): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(DISTINCT v.product_id) AS n FROM variants v JOIN products p ON p.id = v.product_id
       WHERE v.retired = 0 AND v.stock > 0 AND p.status != 'archived' AND v.ring_size GLOB '[0-9][0-9]'`,
    )
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export type SwitchDecision = { variantId: string; target: string; stock: number };
export const RETIRE = 'retire';

/** Checks one choice from the form. Returns an error message, or null. */
export function checkDecision(d: SwitchDecision): string | null {
  if (d.target !== RETIRE && !(US_SIZES as readonly string[]).includes(d.target)) return 'Choose a US size (7 to 13) or "Not sold any more" for every size.';
  if (!Number.isInteger(d.stock) || d.stock < 0 || d.stock > 999) return 'Stock must be a whole number from 0 to 999.';
  if (d.target === RETIRE && d.stock > 0) return 'A size marked "Not sold any more" cannot have stock. Give it a US size instead.';
  return null;
}

/**
 * Applies the choices for one ring at a time; each ring is saved in one
 * batch, so it is either fully moved or not at all. Returns how many rings moved.
 */
export async function applySizeSwitch(db: D1Database, staff: string, decisions: SwitchDecision[]): Promise<number> {
  if (!decisions.length) return 0;
  const ids = decisions.map((d) => d.variantId);
  const { results: chosen } = await db
    .prepare(`SELECT id, product_id AS productId, ring_size AS size, stock FROM variants WHERE retired = 0 AND id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all<{ id: string; productId: string; size: string | null; stock: number }>();
  const now = new Date().toISOString();
  const products = [...new Set(chosen.filter((v) => isTurkishSize(v.size)).map((v) => v.productId))];
  let moved = 0;

  for (const productId of products) {
    const { results: all } = await db
      .prepare('SELECT id, ring_size AS size, stock, retired FROM variants WHERE product_id = ?')
      .bind(productId)
      .all<{ id: string; size: string | null; stock: number; retired: number }>();
    // Which variant now carries each label on this ring.
    const holder = new Map(all.filter((v) => v.size && !isTurkishSize(v.size)).map((v) => [v.size!, v]));
    const finalLabel = new Map(all.filter((v) => !v.retired).map((v) => [v.id, v.size]));
    const stmts: D1PreparedStatement[] = [];
    const move = (variantId: string, delta: number) => {
      if (delta)
        stmts.push(
          db
            .prepare(`INSERT INTO stock_movements (id, variant_id, delta, reason, actor, created_at) VALUES (?, ?, ?, 'adjust', ?, ?)`)
            .bind(crypto.randomUUID(), variantId, delta, staff, now),
        );
    };
    const retire = (v: { id: string; stock: number }) => {
      stmts.push(db.prepare('UPDATE variants SET retired = 1, stock = 0 WHERE id = ?').bind(v.id));
      move(v.id, -v.stock);
      finalLabel.delete(v.id);
    };

    for (const v of chosen.filter((c) => c.productId === productId && isTurkishSize(c.size))) {
      const d = decisions.find((x) => x.variantId === v.id)!;
      if (d.target === RETIRE) {
        retire(v);
        continue;
      }
      const target = holder.get(d.target);
      if (target) {
        // The ring already has this US size: add the counted rings to it.
        if (target.retired) {
          stmts.push(db.prepare('UPDATE variants SET retired = 0 WHERE id = ?').bind(target.id));
          target.retired = 0;
          finalLabel.set(target.id, target.size);
        }
        stmts.push(db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ?').bind(d.stock, target.id));
        move(target.id, d.stock);
        retire(v);
      } else {
        // First size landing on this US size: it becomes that size.
        stmts.push(db.prepare('UPDATE variants SET ring_size = ?, stock = ? WHERE id = ?').bind(d.target, d.stock, v.id));
        move(v.id, d.stock - v.stock);
        holder.set(d.target, { id: v.id, size: d.target, stock: d.stock, retired: 0 });
        finalLabel.set(v.id, d.target);
      }
    }
    // Sizes run small to large on the product page.
    [...finalLabel.entries()]
      .sort(([, a], [, b]) => sizeRank(a ?? '') - sizeRank(b ?? ''))
      .forEach(([id], pos) => stmts.push(db.prepare('UPDATE variants SET position = ? WHERE id = ?').bind(pos, id)));
    stmts.push(summary(db, productId));
    await db.batch(stmts);
    moved++;
  }
  return moved;
}
