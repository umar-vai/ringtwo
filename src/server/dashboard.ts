import { openCustomer } from '../domain/crypto';
import { DISTRICTS, type DistrictCode } from '../domain/bd';

// Numbers for the admin dashboard. Days are Dhaka calendar days (UTC+6).
// "Booked" = not cancelled and not returned; "delivered" = cash collected.

const DHAKA = "'+6 hours'";
const BOOKED = "o.status NOT IN ('cancelled','returned')";

export type Range = { from: string; to: string }; // ISO instants, to exclusive

/** A range of whole Dhaka days ending today, and the same-length range before it. */
export function rangeForDays(days: number, now = new Date()): { current: Range; previous: Range; days: string[] } {
  const dhakaNow = new Date(now.getTime() + 6 * 3600_000);
  const todayStartUtc = Date.UTC(dhakaNow.getUTCFullYear(), dhakaNow.getUTCMonth(), dhakaNow.getUTCDate()) - 6 * 3600_000;
  const end = todayStartUtc + 86400_000;
  const start = end - days * 86400_000;
  const iso = (t: number) => new Date(t).toISOString();
  const list = Array.from({ length: days }, (_, i) => new Date(start + 6 * 3600_000 + i * 86400_000).toISOString().slice(0, 10));
  return { current: { from: iso(start), to: iso(end) }, previous: { from: iso(start - days * 86400_000), to: iso(start) }, days: list };
}

export type Kpis = {
  orders: number;
  booked: number;
  revenue: number;
  delivered: number;
  deliveredOrders: number;
  cancelled: number;
  returned: number;
  items: number;
  customers: number;
  repeatCustomers: number;
};

async function kpis(db: D1Database, r: Range): Promise<Kpis> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS orders,
              SUM(${BOOKED}) AS booked,
              COALESCE(SUM(CASE WHEN ${BOOKED} THEN o.total_minor END), 0) AS revenue,
              COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN o.total_minor END), 0) AS delivered,
              SUM(o.status = 'delivered') AS deliveredOrders,
              SUM(o.status = 'cancelled') AS cancelled,
              SUM(o.status = 'returned') AS returned,
              COUNT(DISTINCT CASE WHEN ${BOOKED} THEN o.phone_hash END) AS customers
       FROM all_orders o WHERE o.created_at >= ? AND o.created_at < ?`,
    )
    .bind(r.from, r.to)
    .first<Omit<Kpis, 'items' | 'repeatCustomers'>>();
  const extra = await db
    .prepare(
      `SELECT
         (SELECT COALESCE(SUM(l.quantity), 0) FROM all_order_lines l JOIN all_orders o ON o.id = l.order_id
            WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2) AS items,
         (SELECT COUNT(DISTINCT o.phone_hash) FROM all_orders o
            WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2
              AND EXISTS (SELECT 1 FROM all_orders p WHERE p.phone_hash = o.phone_hash AND p.created_at < o.created_at
                          AND p.status NOT IN ('cancelled','returned'))) AS repeatCustomers`,
    )
    .bind(r.from, r.to)
    .first<{ items: number; repeatCustomers: number }>();
  const n = (v: unknown) => Number(v ?? 0);
  return {
    orders: n(row?.orders), booked: n(row?.booked), revenue: n(row?.revenue), delivered: n(row?.delivered),
    deliveredOrders: n(row?.deliveredOrders), cancelled: n(row?.cancelled), returned: n(row?.returned),
    customers: n(row?.customers), items: n(extra?.items), repeatCustomers: n(extra?.repeatCustomers),
  };
}

export async function dashboard(db: D1Database, days: number) {
  const { current, previous, days: dayList } = rangeForDays(days);
  const b = [current.from, current.to];
  const [now, before, daily, statuses, topProducts, sizes, districts, channels, coupons, todo, stock] = await Promise.all([
    kpis(db, current),
    kpis(db, previous),
    db
      .prepare(
        `SELECT date(o.created_at, ${DHAKA}) AS day, COUNT(*) AS orders,
                COALESCE(SUM(CASE WHEN ${BOOKED} THEN o.total_minor END), 0) AS revenue,
                SUM(o.status = 'cancelled') AS cancelled
         FROM all_orders o WHERE o.created_at >= ? AND o.created_at < ? GROUP BY day`,
      )
      .bind(...b)
      .all<{ day: string; orders: number; revenue: number; cancelled: number }>(),
    db.prepare('SELECT o.status, COUNT(*) AS n FROM all_orders o WHERE o.created_at >= ? AND o.created_at < ? GROUP BY o.status').bind(...b).all<{ status: string; n: number }>(),
    db
      .prepare(
        `SELECT l.title, SUM(l.quantity) AS qty, SUM(l.line_total_minor) AS revenue
         FROM all_order_lines l JOIN all_orders o ON o.id = l.order_id
         WHERE ${BOOKED} AND o.created_at >= ? AND o.created_at < ?
         GROUP BY l.title ORDER BY qty DESC, revenue DESC LIMIT 8`,
      )
      .bind(...b)
      .all<{ title: string; qty: number; revenue: number }>(),
    db
      .prepare(
        `SELECT COALESCE(l.ring_size, 'One size') AS size, SUM(l.quantity) AS qty
         FROM all_order_lines l JOIN all_orders o ON o.id = l.order_id
         WHERE ${BOOKED} AND o.created_at >= ? AND o.created_at < ?
         GROUP BY size ORDER BY qty DESC LIMIT 10`,
      )
      .bind(...b)
      .all<{ size: string; qty: number }>(),
    db
      .prepare(
        `SELECT o.district_code AS code, COUNT(*) AS orders, SUM(o.total_minor) AS revenue
         FROM all_orders o WHERE ${BOOKED} AND o.created_at >= ? AND o.created_at < ?
         GROUP BY code ORDER BY orders DESC LIMIT 8`,
      )
      .bind(...b)
      .all<{ code: DistrictCode; orders: number; revenue: number }>(),
    db
      .prepare(
        `SELECT o.source, COUNT(*) AS orders, SUM(o.total_minor) AS revenue
         FROM all_orders o WHERE ${BOOKED} AND o.created_at >= ? AND o.created_at < ? GROUP BY o.source ORDER BY orders DESC`,
      )
      .bind(...b)
      .all<{ source: string; orders: number; revenue: number }>(),
    db
      .prepare(
        `SELECT o.coupon_code AS code, COUNT(*) AS orders, SUM(o.discount_minor) AS discount
         FROM all_orders o WHERE o.coupon_code IS NOT NULL AND ${BOOKED} AND o.created_at >= ? AND o.created_at < ?
         GROUP BY code ORDER BY orders DESC LIMIT 8`,
      )
      .bind(...b)
      .all<{ code: string; orders: number; discount: number }>(),
    db.prepare("SELECT status, COUNT(*) AS n FROM orders WHERE status IN ('pending','confirmed','packed','shipped') GROUP BY status").all<{ status: string; n: number }>(),
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM products WHERE status = 'active' AND in_stock = 0) AS soldOut,
           (SELECT COUNT(*) FROM variants v JOIN products p ON p.id = v.product_id WHERE p.status = 'active' AND v.retired = 0 AND v.stock = 1) AS lastOne`,
      )
      .first<{ soldOut: number; lastOne: number }>(),
  ]);

  const byDay = new Map(daily.results.map((d) => [d.day, d]));
  return {
    days,
    now,
    before,
    // Up to 90 days the charts show days; longer ranges add the days up per month ("2025-03").
    bucket: days > 90 ? ('month' as const) : ('day' as const),
    series: bucketSeries(
      dayList.map((day) => ({ day, orders: byDay.get(day)?.orders ?? 0, revenue: byDay.get(day)?.revenue ?? 0, cancelled: byDay.get(day)?.cancelled ?? 0 })),
      days > 90,
    ),
    statuses: Object.fromEntries(statuses.results.map((s) => [s.status, s.n])) as Record<string, number>,
    topProducts: topProducts.results,
    sizes: sizes.results,
    districts: districts.results.map((d) => ({ ...d, name: DISTRICTS[d.code] ?? d.code })),
    channels: channels.results,
    coupons: coupons.results,
    todo: Object.fromEntries(todo.results.map((t) => [t.status, t.n])) as Record<string, number>,
    stock: { soldOut: stock?.soldOut ?? 0, lastOne: stock?.lastOne ?? 0 },
  };
}

type Point = { day: string; orders: number; revenue: number; cancelled: number };

function bucketSeries(points: Point[], monthly: boolean): Point[] {
  if (!monthly) return points;
  const months = new Map<string, Point>();
  for (const p of points) {
    const m = months.get(p.day.slice(0, 7)) ?? { day: p.day.slice(0, 7), orders: 0, revenue: 0, cancelled: 0 };
    m.orders += p.orders;
    m.revenue += p.revenue;
    m.cancelled += p.cancelled;
    months.set(m.day, m);
  }
  return [...months.values()];
}

/** Percent change, or null when there is nothing to compare with. */
export type LowStockRow = { productId: string; title: string; size: string | null; stock: number; image: string | null };

/** Sizes of live rings down to the last one first (still sellable, restock soon), then sold out sizes. */
export async function lowStock(db: D1Database, limit = 8): Promise<LowStockRow[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id AS productId, p.title, v.ring_size AS size, v.stock,
              (SELECT r2_key FROM product_images i WHERE i.product_id = p.id ORDER BY position LIMIT 1) AS image
       FROM variants v JOIN products p ON p.id = v.product_id
       WHERE p.status = 'active' AND v.retired = 0 AND v.stock <= 1
       ORDER BY v.stock DESC, p.updated_at DESC LIMIT ?`,
    )
    .bind(limit)
    .all<LowStockRow>();
  return results;
}

export function growth(now: number, before: number): number | null {
  if (before === 0) return now === 0 ? 0 : null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

export type CustomerRow = {
  phoneHash: string;
  name: string | null;
  phone: string | null;
  district: string;
  orders: number;
  booked: number;
  spent: number;
  cancelled: number;
  firstOrder: string;
  lastOrder: string;
  lastReference: string;
};

/**
 * Customers are grouped by phone number (its HMAC). Name and phone come from
 * their latest order, decrypted only for the rows shown.
 */
export type CustomerSort = 'recent' | 'spent' | 'orders' | 'first' | 'cancelled';

export async function customers(
  db: D1Database,
  key: string | undefined,
  opts: { phoneHash?: string | null; sort?: CustomerSort; dir?: 'asc' | 'desc'; limit?: number } = {},
): Promise<CustomerRow[]> {
  const d = opts.dir === 'asc' ? 'ASC' : 'DESC';
  const order = {
    recent: `lastOrder ${d}`,
    spent: `spent ${d}`,
    orders: `booked ${d}, spent DESC`,
    first: `firstOrder ${d}`,
    cancelled: `cancelled ${d}, lastOrder DESC`,
  }[opts.sort ?? 'recent'];
  const { results } = await db
    .prepare(
      `SELECT o.phone_hash AS phoneHash, COUNT(*) AS orders,
              SUM(o.status NOT IN ('cancelled','returned')) AS booked,
              COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','returned') THEN o.total_minor END), 0) AS spent,
              SUM(o.status = 'cancelled') AS cancelled,
              MIN(o.created_at) AS firstOrder, MAX(o.created_at) AS lastOrder,
              (SELECT x.id FROM all_orders x WHERE x.phone_hash = o.phone_hash ORDER BY x.created_at DESC LIMIT 1) AS lastId
       FROM all_orders o ${opts.phoneHash ? 'WHERE o.phone_hash = ?' : ''}
       GROUP BY o.phone_hash ORDER BY ${order} LIMIT ?`,
    )
    .bind(...(opts.phoneHash ? [opts.phoneHash] : []), opts.limit ?? 100)
    .all<Omit<CustomerRow, 'name' | 'phone' | 'district' | 'lastReference'> & { lastId: string }>();
  if (!results.length) return [];
  const lastOrders = await db.batch<{ reference: string; cipher: string; district: DistrictCode }>(
    results.map((r) => db.prepare('SELECT reference, customer_cipher AS cipher, district_code AS district FROM all_orders WHERE id = ?').bind(r.lastId)),
  );
  return Promise.all(
    results.map(async (r, i) => {
      const last = lastOrders[i]!.results[0];
      let name: string | null = null;
      let phone: string | null = null;
      try {
        const c = await openCustomer(last!.cipher, r.lastId, key);
        name = c.name;
        phone = c.phone.replace(/^\+88/, '');
      } catch {
        // Unreadable rows still show their numbers.
      }
      const { lastId: _, ...rest } = r;
      return { ...rest, name, phone, district: DISTRICTS[last!.district] ?? last!.district, lastReference: last!.reference };
    }),
  );
}
