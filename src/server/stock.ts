import { summary } from './admin';

// Stock for many sizes at once: the stock page in the admin and the CSV file
// (download, change in Excel, upload). A number typed or uploaded is the
// counted total, so stock becomes exactly that number. Every change is only
// applied if the stock is still what the staff member saw, so a sale that
// happened in between is never overwritten; such rows are reported back.

export const STOCK_MAX = 999;

export type StockRow = {
  variantId: string;
  productId: string;
  title: string;
  status: string;
  sku: string;
  size: string | null;
  stock: number;
  image: string | null;
};

export type StockSort = 'product' | 'sku' | 'stock' | 'size';
// Sizes sort by their number ("US 7" before "US 10"); Free Size and One size come first.
const SIZE_NUMBER = "CAST(REPLACE(COALESCE(v.ring_size, ''), 'US ', '') AS REAL)";
const SORT_SQL: Record<StockSort, string> = { product: 'p.title COLLATE NOCASE', sku: 'v.sku', stock: 'v.stock', size: SIZE_NUMBER };

/** Every size label still sold, in size order, for the size picker. */
export async function stockSizes(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT v.ring_size AS size FROM variants v JOIN products p ON p.id = v.product_id
       WHERE v.retired = 0 AND p.status != 'archived' AND v.ring_size IS NOT NULL
       ORDER BY ${SIZE_NUMBER}, v.ring_size`,
    )
    .all<{ size: string }>();
  return results.map((r) => r.size);
}

/** Every size that is still sold, with its product. Draft and active products both. */
export async function stockSheet(
  db: D1Database,
  opts: { q?: string; category?: string; size?: string; only?: 'all' | 'zero' | 'active'; sort?: StockSort; dir?: 'asc' | 'desc'; limit?: number; offset?: number } = {},
): Promise<StockRow[]> {
  const where = ['v.retired = 0', "p.status != 'archived'"];
  const binds: unknown[] = [];
  if (opts.q) {
    where.push('(p.title LIKE ? OR v.sku LIKE ?)');
    binds.push(`%${opts.q}%`, `%${opts.q}%`);
  }
  if (opts.category) {
    where.push('p.id IN (SELECT product_id FROM product_categories WHERE category_id = ?)');
    binds.push(opts.category);
  }
  if (opts.size) {
    where.push('v.ring_size = ?');
    binds.push(opts.size);
  }
  if (opts.only === 'zero') where.push('v.stock = 0');
  if (opts.only === 'active') where.push("p.status = 'active'");
  const paging = opts.limit ? ' LIMIT ? OFFSET ?' : '';
  if (opts.limit) binds.push(opts.limit, opts.offset ?? 0);
  const { results } = await db
    .prepare(
      `SELECT v.id AS variantId, p.id AS productId, p.title, p.status, v.sku, v.ring_size AS size, v.stock,
              (SELECT r2_key FROM product_images i WHERE i.product_id = p.id ORDER BY position LIMIT 1) AS image
       FROM variants v JOIN products p ON p.id = v.product_id
       WHERE ${where.join(' AND ')} ORDER BY ${SORT_SQL[opts.sort ?? 'product']} ${opts.dir === 'desc' ? 'DESC' : 'ASC'}, p.title COLLATE NOCASE, v.position${paging}`,
    )
    .bind(...binds)
    .all<StockRow>();
  return results;
}

/** How many sizes match the same filters, and how many rings are in them. For paging. */
export async function stockSheetTotals(
  db: D1Database,
  opts: { q?: string; category?: string; size?: string; only?: 'all' | 'zero' | 'active' } = {},
): Promise<{ sizes: number; rings: number }> {
  const where = ['v.retired = 0', "p.status != 'archived'"];
  const binds: unknown[] = [];
  if (opts.q) {
    where.push('(p.title LIKE ? OR v.sku LIKE ?)');
    binds.push(`%${opts.q}%`, `%${opts.q}%`);
  }
  if (opts.category) {
    where.push('p.id IN (SELECT product_id FROM product_categories WHERE category_id = ?)');
    binds.push(opts.category);
  }
  if (opts.size) {
    where.push('v.ring_size = ?');
    binds.push(opts.size);
  }
  if (opts.only === 'zero') where.push('v.stock = 0');
  if (opts.only === 'active') where.push("p.status = 'active'");
  const row = await db
    .prepare(`SELECT COUNT(*) AS sizes, COALESCE(SUM(v.stock), 0) AS rings FROM variants v JOIN products p ON p.id = v.product_id WHERE ${where.join(' AND ')}`)
    .bind(...binds)
    .first<{ sizes: number; rings: number }>();
  return row ?? { sizes: 0, rings: 0 };
}

/** The sheet as CSV for Excel. A BOM so Excel reads Bangla and other text as UTF-8. */
export function stockCsv(rows: StockRow[]): string {
  const cell = (v: string | number | null) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [['sku', 'product', 'size', 'stock'], ...rows.map((r) => [r.sku, r.title, r.size ?? '', r.stock])];
  return '﻿' + lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Reads CSV text (comma or semicolon, quotes allowed) into rows of cells. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export type StockChange = { variantId: string; sku: string; title: string; size: string | null; from: number; to: number };
export type CsvCheck = { changes: StockChange[]; unchanged: number; problems: string[] };

/**
 * Compares an uploaded CSV with the stock now. Needs a "sku" and a "stock"
 * column; other columns are ignored. Nothing is saved here.
 */
export async function checkStockCsv(db: D1Database, text: string): Promise<CsvCheck> {
  const rows = parseCsv(text);
  const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const skuCol = head.indexOf('sku');
  const stockCol = head.indexOf('stock');
  if (skuCol < 0 || stockCol < 0) return { changes: [], unchanged: 0, problems: ['The file needs a "sku" column and a "stock" column. Download the stock file and use it as the starting point.'] };
  const current = new Map((await stockSheet(db)).map((r) => [r.sku.toUpperCase(), r]));
  const changes: StockChange[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  let unchanged = 0;
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const sku = (r[skuCol] ?? '').trim().toUpperCase();
    const raw = (r[stockCol] ?? '').trim();
    if (!sku) return;
    const v = current.get(sku);
    if (!v) return void problems.push(`Line ${line}: no size with SKU "${sku}".`);
    if (seen.has(sku)) return void problems.push(`Line ${line}: SKU ${sku} appears twice; only the first was used.`);
    seen.add(sku);
    if (raw === '') return void unchanged++;
    const to = Number(raw);
    if (!Number.isInteger(to) || to < 0 || to > STOCK_MAX) return void problems.push(`Line ${line}: stock "${raw}" for ${sku} must be a whole number from 0 to ${STOCK_MAX}.`);
    if (to === v.stock) return void unchanged++;
    changes.push({ variantId: v.variantId, sku: v.sku, title: v.title, size: v.size, from: v.stock, to });
  });
  return { changes, unchanged, problems };
}

/**
 * Sets each size to its counted number, but only where the stock is still
 * `from`. Logs a stock movement for each change and refreshes in_stock.
 * Returns how many were saved and which SKUs changed in the meantime.
 */
export async function applyStockCounts(
  db: D1Database,
  staff: string,
  changes: { variantId: string; from: number; to: number }[],
): Promise<{ saved: number; skipped: string[] }> {
  const valid = changes.filter((c) => c.from !== c.to && Number.isInteger(c.to) && c.to >= 0 && c.to <= STOCK_MAX && Number.isInteger(c.from));
  if (!valid.length) return { saved: 0, skipped: [] };
  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  for (const c of valid) {
    stmts.push(
      db.prepare('UPDATE variants SET stock = ? WHERE id = ? AND stock = ? AND retired = 0').bind(c.to, c.variantId, c.from),
      // Logged only when the update above really changed the row.
      db
        .prepare(`INSERT INTO stock_movements (id, variant_id, delta, reason, actor, created_at) SELECT ?, ?, ?, 'adjust', ?, ? WHERE changes() = 1`)
        .bind(crypto.randomUUID(), c.variantId, c.to - c.from, staff, now),
    );
  }
  const products = await db
    .prepare(`SELECT DISTINCT product_id AS id FROM variants WHERE id IN (${valid.map(() => '?').join(',')})`)
    .bind(...valid.map((c) => c.variantId))
    .all<{ id: string }>();
  for (const p of products.results) stmts.push(summary(db, p.id));
  const results = await db.batch(stmts);
  const missed = valid.filter((_, i) => results[i * 2]!.meta.changes !== 1);
  let skipped: string[] = [];
  if (missed.length) {
    const { results: rows } = await db
      .prepare(`SELECT sku FROM variants WHERE id IN (${missed.map(() => '?').join(',')})`)
      .bind(...missed.map((c) => c.variantId))
      .all<{ sku: string }>();
    skipped = rows.map((r) => r.sku);
  }
  return { saved: valid.length - missed.length, skipped };
}
