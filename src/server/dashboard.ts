import { openCustomer } from '../domain/crypto';
import { DISTRICTS, type DistrictCode } from '../domain/bd';

// Numbers for the admin dashboard. Days are Dhaka calendar days (UTC+6).
// "Booked" = not cancelled and not returned; "delivered" is order value, not verified cash.

const DHAKA = "'+6 hours'";
const BOOKED = "o.status NOT IN ('cancelled','returned')";
// Old shop statuses that all_orders maps to a booked order (everything but cancelled and returned).
const LEGACY_BOOKED = "('completed','processing','on-hold','pending')";

/**
 * Lines of booked orders created between ?1 and ?2, from the real tables.
 * Going through the all_order_lines view makes SQLite read and index every
 * line ever sold on each dashboard load; this starts from the orders in the
 * range (created_at indexes) and walks their lines by primary key instead.
 * Columns: title, ring_size, quantity, line_total_minor.
 */
const LINES_IN_RANGE = `(
  SELECT l.title, l.ring_size, l.quantity, l.line_total_minor
    FROM orders o JOIN order_lines l ON l.order_id = o.id
    WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2
  UNION ALL
  SELECT m.title, m.ring_size, m.quantity, m.line_total_minor
    FROM orders o JOIN order_manual_lines m ON m.order_id = o.id
    WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2
  UNION ALL
  SELECT ll.title, ll.ring_size, ll.quantity, ll.line_total_minor
    FROM legacy_orders lo JOIN legacy_order_lines ll ON ll.woo_id = lo.woo_id
    WHERE lo.status IN ${LEGACY_BOOKED} AND lo.created_at >= ?1 AND lo.created_at < ?2
)`;

export type Range = { from: string; to: string }; // ISO instants, to exclusive

/** A range of whole Dhaka days ending today, and the same-length range before it. */
export type Period = { current: Range; previous: Range; days: string[]; previousDays: string[] };

const DAY = 86400_000;
const SIX_HOURS = 6 * 3600_000;
const iso = (t: number) => new Date(t).toISOString();
const dayLabels = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) => new Date(start + SIX_HOURS + i * DAY).toISOString().slice(0, 10));

/** `count` whole Dhaka days starting at `start` (a UTC instant at Dhaka midnight), and the same length before it. */
function period(start: number, count: number): Period {
  const end = start + count * DAY;
  const before = start - count * DAY;
  return {
    current: { from: iso(start), to: iso(end) },
    previous: { from: iso(before), to: iso(start) },
    days: dayLabels(start, count),
    previousDays: dayLabels(before, count),
  };
}

function dhakaToday(now: Date): string {
  return new Date(now.getTime() + SIX_HOURS).toISOString().slice(0, 10);
}

/** A range of whole Dhaka days ending today, and the same-length range before it. */
export function rangeForDays(days: number, now = new Date()): Period {
  const end = Date.parse(`${dhakaToday(now)}T00:00:00Z`) - SIX_HOURS + DAY;
  return period(end - days * DAY, days);
}

export const MAX_RANGE_DAYS = 1100;
const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/**
 * A range between two Dhaka calendar days, both included. Swaps them when
 * reversed, never goes past today, and is capped at MAX_RANGE_DAYS.
 * Returns null when either day is not a real date.
 */
export function rangeForDates(from: string | null, to: string | null, now = new Date()): (Period & { from: string; to: string }) | null {
  if (!isDay(from) || !isDay(to)) return null;
  const today = dhakaToday(now);
  let a = from <= to ? from : to;
  let b = from <= to ? to : from;
  if (a > today) return null;
  if (b > today) b = today;
  let count = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY) + 1;
  if (count > MAX_RANGE_DAYS) {
    count = MAX_RANGE_DAYS;
    a = new Date(Date.parse(`${b}T00:00:00Z`) - (count - 1) * DAY).toISOString().slice(0, 10);
  }
  return { ...period(Date.parse(`${a}T00:00:00Z`) - SIX_HOURS, count), from: a, to: b };
}

/** First and last day of a "YYYY-MM" month, or null when it is not a real month. */
export function monthBounds(month: string | null): { from: string; to: string } | null {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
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

export async function kpis(db: D1Database, r: Range): Promise<Kpis> {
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
         (SELECT COALESCE(SUM(quantity), 0) FROM ${LINES_IN_RANGE}) AS items,
         (SELECT COUNT(*) FROM (
            SELECT o.phone_hash FROM orders o
             WHERE ${BOOKED} AND o.created_at >= ?1 AND o.created_at < ?2
               AND (EXISTS (SELECT 1 FROM orders p WHERE p.phone_hash = o.phone_hash AND p.created_at < o.created_at
                              AND p.status NOT IN ('cancelled','returned'))
                    OR EXISTS (SELECT 1 FROM legacy_orders q WHERE q.phone_hash = o.phone_hash AND q.created_at < o.created_at
                                 AND q.status IN ${LEGACY_BOOKED}))
            UNION
            SELECT COALESCE(lo.phone_hash, 'no-phone:' || lo.woo_id) FROM legacy_orders lo
             WHERE lo.status IN ${LEGACY_BOOKED} AND lo.created_at >= ?1 AND lo.created_at < ?2
               AND (EXISTS (SELECT 1 FROM orders p WHERE p.phone_hash = lo.phone_hash AND p.created_at < lo.created_at
                              AND p.status NOT IN ('cancelled','returned'))
                    OR EXISTS (SELECT 1 FROM legacy_orders q WHERE q.phone_hash = lo.phone_hash AND q.created_at < lo.created_at
                                 AND q.status IN ${LEGACY_BOOKED}))
          )) AS repeatCustomers`,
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

/** `period` is a number of days ending today, or a ready made range from rangeForDates. */
export async function dashboard(db: D1Database, spec: number | Period) {
  const p = typeof spec === 'number' ? rangeForDays(spec) : spec;
  const { current, previous, days: dayList, previousDays: prevDays } = p;
  const days = dayList.length;
  // "Today" in the header is always the real today, even when a past range is shown.
  const todayStart = rangeForDays(1).current;
  const b = [current.from, current.to];
  const [now, before, daily, statuses, topProducts, sizes, districts, channels, coupons, todo, stock, prevDaily, heat, sizeStock, money, todayRow] = await Promise.all([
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
        `SELECT title, SUM(quantity) AS qty, SUM(line_total_minor) AS revenue
         FROM ${LINES_IN_RANGE} GROUP BY title ORDER BY qty DESC, revenue DESC LIMIT 8`,
      )
      .bind(...b)
      .all<{ title: string; qty: number; revenue: number }>(),
    db
      .prepare(
        `SELECT COALESCE(ring_size, 'One size') AS size, SUM(quantity) AS qty
         FROM ${LINES_IN_RANGE} GROUP BY size ORDER BY qty DESC LIMIT 40`,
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
    // Open orders per step, with how long the oldest one has waited in it.
    db
      .prepare("SELECT status, COUNT(*) AS n, MIN(updated_at) AS oldest FROM orders WHERE status IN ('pending','confirmed','packed','shipped') GROUP BY status")
      .all<{ status: string; n: number; oldest: string }>(),
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM products WHERE status = 'active' AND in_stock = 0) AS soldOut,
           (SELECT COUNT(*) FROM variants v JOIN products p ON p.id = v.product_id WHERE p.status = 'active' AND v.retired = 0 AND v.stock = 1) AS lastOne`,
      )
      .first<{ soldOut: number; lastOne: number }>(),
    // The same days of the period before, for the comparison lines.
    db
      .prepare(
        `SELECT date(o.created_at, ${DHAKA}) AS day, COALESCE(SUM(CASE WHEN ${BOOKED} THEN o.total_minor END), 0) AS revenue, COUNT(*) AS orders
         FROM all_orders o WHERE o.created_at >= ? AND o.created_at < ? GROUP BY day`,
      )
      .bind(previous.from, previous.to)
      .all<{ day: string; revenue: number; orders: number }>(),
    // When customers order: Dhaka weekday (0 = Sunday) and 3 hour block.
    db
      .prepare(
        `SELECT CAST(strftime('%w', o.created_at, ${DHAKA}) AS INTEGER) AS wd, CAST(strftime('%H', o.created_at, ${DHAKA}) AS INTEGER) / 3 AS block, COUNT(*) AS n
         FROM all_orders o WHERE o.created_at >= ? AND o.created_at < ? GROUP BY wd, block`,
      )
      .bind(...b)
      .all<{ wd: number; block: number; n: number }>(),
    // Rings on hand per size, live products only.
    db
      .prepare(
        `SELECT v.ring_size AS size, SUM(v.stock) AS stock FROM variants v JOIN products p ON p.id = v.product_id
         WHERE p.status = 'active' AND v.retired = 0 AND v.ring_size IS NOT NULL GROUP BY v.ring_size`,
      )
      .all<{ size: string; stock: number }>(),
    // Invoices issued in the period and the verified money recorded on them.
    db
      .prepare(
        `SELECT COUNT(*) AS invoices, COALESCE(SUM(i.total_minor), 0) AS invoiced, COALESCE(SUM(MIN(p.paid, i.total_minor)), 0) AS collected
         FROM sales_invoices i JOIN orders o ON o.id = i.order_id
         LEFT JOIN (SELECT invoice_sequence, SUM(CASE WHEN kind = 'collected' THEN amount_minor ELSE -amount_minor END) AS paid
                    FROM sales_payment_events GROUP BY invoice_sequence) p ON p.invoice_sequence = i.sequence
         WHERE i.issued_at >= ? AND i.issued_at < ? AND o.status NOT IN ('cancelled','returned')`,
      )
      .bind(...b)
      .first<{ invoices: number; invoiced: number; collected: number }>(),
    // Today and yesterday (Dhaka) for the header.
    db
      .prepare(
        `SELECT SUM(o.created_at >= ?1) AS todayOrders,
                COALESCE(SUM(CASE WHEN o.created_at >= ?1 AND ${BOOKED} THEN o.total_minor END), 0) AS todaySales,
                SUM(o.created_at < ?1) AS yesterdayOrders,
                COALESCE(SUM(CASE WHEN o.created_at < ?1 AND ${BOOKED} THEN o.total_minor END), 0) AS yesterdaySales
         FROM all_orders o WHERE o.created_at >= ?2 AND o.created_at < ?3`,
      )
      .bind(todayStart.from, new Date(Date.parse(todayStart.from) - DAY).toISOString(), todayStart.to)
      .first<{ todayOrders: number; todaySales: number; yesterdayOrders: number; yesterdaySales: number }>(),
  ]);

  const byDay = new Map(daily.results.map((d) => [d.day, d]));
  const prevByDay = new Map(prevDaily.results.map((d) => [d.day, d]));
  const heatmap = Array.from({ length: 7 }, () => Array<number>(8).fill(0));
  for (const h of heat.results) heatmap[h.wd]![h.block] = h.n;
  const n = (v: unknown) => Number(v ?? 0);
  return {
    days,
    range: current,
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
    oldest: Object.fromEntries(todo.results.map((t) => [t.status, t.oldest])) as Record<string, string>,
    /** Previous period, one point per chart point, in the same order. */
    previousSeries: bucketSeries(
      prevDays.map((day) => ({ day, orders: prevByDay.get(day)?.orders ?? 0, revenue: prevByDay.get(day)?.revenue ?? 0, cancelled: 0 })),
      days > 90,
    ),
    /** Orders by Dhaka weekday (0 = Sunday) and 3 hour block (0 = midnight to 3am). */
    heatmap,
    sizeStock: sizeStock.results.map((r) => ({ size: r.size, stock: n(r.stock) })),
    money: { invoices: n(money?.invoices), invoiced: n(money?.invoiced), collected: n(money?.collected) },
    today: {
      orders: n(todayRow?.todayOrders),
      sales: n(todayRow?.todaySales),
      yesterdayOrders: n(todayRow?.yesterdayOrders),
      yesterdaySales: n(todayRow?.yesterdaySales),
    },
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
      // The last order is looked up only for the rows that survive LIMIT, not for every customer.
      `SELECT g.*,
              (SELECT x.id FROM all_orders x WHERE x.phone_hash = g.phoneHash ORDER BY x.created_at DESC LIMIT 1) AS lastId
       FROM (
         SELECT o.phone_hash AS phoneHash, COUNT(*) AS orders,
                SUM(o.status NOT IN ('cancelled','returned')) AS booked,
                COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','returned') THEN o.total_minor END), 0) AS spent,
                SUM(o.status = 'cancelled') AS cancelled,
                MIN(o.created_at) AS firstOrder, MAX(o.created_at) AS lastOrder
         FROM all_orders o ${opts.phoneHash ? 'WHERE o.phone_hash = ?' : ''}
         GROUP BY o.phone_hash ORDER BY ${order} LIMIT ?
       ) g
       ORDER BY ${order}`,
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
