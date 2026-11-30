import { kpis, type Period, type Range } from './dashboard';
import { invoiceNumber } from './receipts';
export const METRICS = ['sales','orders','delivered','average','customers','cancelled','open','cash','cash-website','cash-offline'] as const;
export type Metric = typeof METRICS[number];
export const isMetric = (v: string | null): v is Metric => METRICS.includes(v as Metric);
const BOOKED = "o.status NOT IN ('cancelled','returned')";
const OPEN = "o.status IN ('pending','confirmed','packed','shipped')";
const PER = 30;
type OrderRow = { reference:string; createdAt:string; status:string; source:string; district:string; subtotal:number; shipping:number; discount:number; total:number; items:number };
type CustomerRow = { reference:string; orders:number; total:number; first:string; last:string; repeat:number };
type CashRow = { sequence:number; invoice:string; reference:string; createdAt:string; source:string; total:number; paid:number; status:string };
type Breakdown = { label:string; orders:number; value:number };
type Day = { day:string; orders:number; value:number };
const PAID = "COALESCE(MIN(p.paid,i.total_minor),0)";
const invoiceFrom = "FROM sales_invoices i JOIN orders o ON o.id=i.order_id LEFT JOIN (SELECT invoice_sequence, SUM(CASE WHEN kind='collected' THEN amount_minor ELSE -amount_minor END) AS paid FROM sales_payment_events GROUP BY invoice_sequence) p ON p.invoice_sequence=i.sequence";
const cashWhere = (metric:Metric) => "WHERE i.issued_at>=? AND i.issued_at<? AND " + BOOKED + (metric === 'cash-website' ? " AND i.source='website'" : metric === 'cash-offline' ? " AND i.source<>'website'" : "");
async function cashTotals(db:D1Database, metric:Metric, range:Range) {
  const row = await db.prepare("SELECT COUNT(*) AS invoices, COALESCE(SUM(i.total_minor),0) AS invoiced, COALESCE(SUM("+PAID+"),0) AS collected "+invoiceFrom+" "+cashWhere(metric)).bind(range.from,range.to).first<{invoices:number;invoiced:number;collected:number}>();
  return row ?? {invoices:0,invoiced:0,collected:0};
}
export async function metricReport(db:D1Database, metric:Metric, period:Period, requestedPage=1) {
  const page = Math.max(1,Math.min(100000,Math.floor(requestedPage)||1));
  const b = [period.current.from,period.current.to];
  const offset = (page-1)*PER;
  if (metric === 'cash' || metric === 'cash-website' || metric === 'cash-offline') {
    const where = cashWhere(metric);
    const [current,previous,rows,channels,daily] = await Promise.all([
      cashTotals(db,metric,period.current),cashTotals(db,metric,period.previous),
      db.prepare("SELECT i.sequence,o.reference,i.issued_at AS createdAt,i.source,i.total_minor AS total,"+PAID+" AS paid,o.status "+invoiceFrom+" "+where+" ORDER BY i.issued_at DESC,i.sequence DESC LIMIT ? OFFSET ?").bind(...b,PER,offset).all<Omit<CashRow, 'invoice'>>(),
      db.prepare("SELECT i.source AS label,COUNT(*) AS orders,SUM(i.total_minor) AS value "+invoiceFrom+" "+where+" GROUP BY i.source ORDER BY value DESC").bind(...b).all<Breakdown>(),
      db.prepare("SELECT date(i.issued_at,'+6 hours') AS day,COUNT(*) AS orders,SUM(i.total_minor) AS value "+invoiceFrom+" "+where+" GROUP BY day ORDER BY day").bind(...b).all<Day>(),
    ]);
    return {kind:'cash' as const,current,previous,rows:rows.results.map(r=>({...r,invoice:invoiceNumber(r.sequence)})),channels:channels.results,daily:daily.results,count:current.invoices,page,per:PER};
  }
  const live = metric === 'open';
  const base = live ? "FROM orders o WHERE "+OPEN : "FROM all_orders o WHERE o.created_at>=? AND o.created_at<?";
  const binds = live ? [] : b;
  const filtered = base + (['sales','average','customers'].includes(metric) ? " AND "+BOOKED : metric === 'delivered' ? " AND o.status='delivered'" : metric === 'cancelled' ? " AND o.status='cancelled'" : "");
  const [current,previous,stats,channels,statuses,daily,products,districts,coupons,sizes] = await Promise.all([
    kpis(db,period.current),kpis(db,period.previous),
    db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(o.total_minor),0) AS total "+filtered).bind(...binds).first<{n:number;total:number}>(),
    db.prepare("SELECT o.source AS label,COUNT(*) AS orders,COALESCE(SUM(o.total_minor),0) AS value "+filtered+" GROUP BY o.source ORDER BY orders DESC").bind(...binds).all<Breakdown>(),
    db.prepare("SELECT o.status AS label,COUNT(*) AS orders,COALESCE(SUM(o.total_minor),0) AS value "+filtered+" GROUP BY o.status ORDER BY orders DESC").bind(...binds).all<Breakdown>(),
    db.prepare("SELECT date(o.created_at,'+6 hours') AS day,COUNT(*) AS orders,COALESCE(SUM(o.total_minor),0) AS value "+filtered+" GROUP BY day ORDER BY day").bind(...binds).all<Day>(),
    db.prepare("SELECT l.title AS label,SUM(l.quantity) AS orders,SUM(l.line_total_minor) AS value FROM all_order_lines l JOIN "+(live?"orders":"all_orders")+" o ON o.id=l.order_id WHERE "+filtered.split(" WHERE ")[1]+" GROUP BY l.title ORDER BY orders DESC, value DESC").bind(...binds).all<Breakdown>(),
    db.prepare("SELECT o.district_code AS label,COUNT(*) AS orders,COALESCE(SUM(o.total_minor),0) AS value "+filtered+" GROUP BY o.district_code ORDER BY orders DESC").bind(...binds).all<Breakdown>(),
    db.prepare("SELECT o.coupon_code AS label,COUNT(*) AS orders,COALESCE(SUM(o.discount_minor),0) AS value "+filtered+" AND o.coupon_code IS NOT NULL GROUP BY o.coupon_code ORDER BY orders DESC").bind(...binds).all<Breakdown>(),
    db.prepare("SELECT COALESCE(l.ring_size,'One size') AS label,SUM(l.quantity) AS orders,SUM(l.line_total_minor) AS value FROM all_order_lines l JOIN "+(live?"orders":"all_orders")+" o ON o.id=l.order_id WHERE "+filtered.split(" WHERE ")[1]+" GROUP BY label ORDER BY orders DESC").bind(...binds).all<Breakdown>(),
  ]);
  const common = {current,previous,channels:channels.results,statuses:statuses.results,daily:daily.results,products:products.results,districts:districts.results,coupons:coupons.results,sizes:sizes.results,total:stats?.total??0,page,per:PER};
  if(metric === 'customers'){
    // The same phone-HMAC and booked-order rule as the KPI. Do not expose the hash or decrypted customer data.
    const rows = await db.prepare("SELECT MIN(o.reference) AS reference,COUNT(*) AS orders,SUM(o.total_minor) AS total,MIN(o.created_at) AS first,MAX(o.created_at) AS last,MAX(EXISTS(SELECT 1 FROM all_orders p WHERE p.phone_hash=o.phone_hash AND p.created_at<o.created_at AND p.status NOT IN ('cancelled','returned'))) AS repeat "+filtered+" GROUP BY o.phone_hash ORDER BY last DESC,reference LIMIT ? OFFSET ?").bind(...binds,PER,offset).all<CustomerRow>();
    return {...common,kind:'customers' as const,rows:rows.results,count:current.customers};
  }
  const rows = await db.prepare("SELECT o.reference,o.created_at AS createdAt,o.status,o.source,o.district_code AS district,o.subtotal_minor AS subtotal,o.shipping_minor AS shipping,o.discount_minor AS discount,o.total_minor AS total,COALESCE((SELECT SUM(quantity) FROM all_order_lines l WHERE l.order_id=o.id),0) AS items "+filtered+" ORDER BY o.created_at DESC,o.reference DESC LIMIT ? OFFSET ?").bind(...binds,PER,offset).all<OrderRow>();
  return {...common,kind:'orders' as const,rows:rows.results,count:stats?.n??0};
}
