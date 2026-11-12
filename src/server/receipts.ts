/** Admin-only invoice and verified collection reads. No public API. */
export type SalesGroup = 'website' | 'offline';
export type PaymentKind = 'collected' | 'refunded';
export type PaymentMethod = 'cash' | 'cod' | 'bank' | 'mobile_wallet' | 'other';

export type SalesInvoice = {
  sequence: number;
  orderId: string;
  reference: string;
  status: string;
  source: string;
  channel: string;
  totalMinor: number;
  issuedAt: string;
  netCollectedMinor: number;
  invoiceNumber: string;
  paymentStatus: 'unpaid' | 'partially_paid' | 'paid' | 'no_payment_due';
};

export function invoiceNumber(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('invalid_sequence');
  return 'RH-INV-' + String(sequence).padStart(6, '0');
}

const query = `
  SELECT i.sequence, i.order_id AS orderId, o.reference, o.status,
         i.source, COALESCE(so.channel, i.source) AS channel,
         i.total_minor AS totalMinor, i.issued_at AS issuedAt,
         COALESCE(SUM(CASE WHEN pay.kind='collected' THEN pay.amount_minor
                            WHEN pay.kind='refunded' THEN -pay.amount_minor ELSE 0 END),0) AS netCollectedMinor
  FROM sales_invoices i
  JOIN orders o ON o.id=i.order_id
  LEFT JOIN sales_order_origins so ON so.order_id=i.order_id
  LEFT JOIN sales_payment_events pay ON pay.invoice_sequence=i.sequence
`;

type RawInvoice = Omit<SalesInvoice, 'invoiceNumber' | 'paymentStatus'>;
export function describeInvoice(row: RawInvoice): SalesInvoice {
  const paymentStatus = row.totalMinor === 0 ? 'no_payment_due'
    : row.netCollectedMinor <= 0 ? 'unpaid'
    : row.netCollectedMinor >= row.totalMinor ? 'paid' : 'partially_paid';
  return { ...row, invoiceNumber: invoiceNumber(row.sequence), paymentStatus };
}

export type PayFilter = 'all' | 'unpaid' | 'partial' | 'paid';

export async function listSalesInvoices(db: D1Database, group: SalesGroup, page = 1, search = '', pay: PayFilter = 'all') {
  const safePage = Number.isSafeInteger(page) && page > 0 && page <= 1000 ? page : 1;
  const binds: (string | number)[] = [];
  let where = group === 'website' ? "i.source='website'" : "i.source<>'website'";
  // Search by receipt number (RH-INV-000012, 12) or order reference.
  const term = search.trim().slice(0, 40);
  if (term) {
    const digits = term.replace(/^rh-?inv-?/i, '');
    where += ' AND (o.reference LIKE ?' + (/^\d{1,10}$/.test(digits) ? ' OR i.sequence = ?' : '') + ')';
    binds.push(term.toUpperCase() + '%');
    if (/^\d{1,10}$/.test(digits)) binds.push(Number(digits));
  }
  const net = "COALESCE(SUM(CASE WHEN pay.kind='collected' THEN pay.amount_minor WHEN pay.kind='refunded' THEN -pay.amount_minor ELSE 0 END),0)";
  const having = pay === 'unpaid' ? ` HAVING ${net} <= 0` : pay === 'paid' ? ` HAVING ${net} >= i.total_minor AND i.total_minor > 0`
    : pay === 'partial' ? ` HAVING ${net} > 0 AND ${net} < i.total_minor` : '';
  const rows = await db.prepare(
    query + `WHERE ${where} GROUP BY i.sequence${having} ORDER BY i.sequence DESC LIMIT 30 OFFSET ?`,
  ).bind(...binds, (safePage - 1) * 30).all<RawInvoice>();
  return rows.results.map(describeInvoice);
}

export async function salesInvoiceStats(db: D1Database) {
  const result = await db.prepare(
    `SELECT CASE WHEN i.source='website' THEN 'website' ELSE 'offline' END AS salesGroup,
            COUNT(*) AS invoices,
            COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','returned') THEN i.total_minor ELSE 0 END),0) AS bookedMinor,
            SUM(o.status NOT IN ('cancelled','returned')) AS kept,
            COALESCE(SUM((SELECT SUM(CASE WHEN pay.kind='collected' THEN pay.amount_minor ELSE -pay.amount_minor END)
                          FROM sales_payment_events pay WHERE pay.invoice_sequence=i.sequence)),0) AS receivedMinor
     FROM sales_invoices i JOIN orders o ON o.id=i.order_id
     GROUP BY salesGroup`,
  ).all<{ salesGroup: SalesGroup; invoices: number; bookedMinor: number; kept: number; receivedMinor: number }>();
  return result.results;
}

export async function getSalesInvoice(db: D1Database, sequence: number) {
  if (!Number.isSafeInteger(sequence) || sequence < 1) return null;
  const row = await db.prepare(query + ' WHERE i.sequence=? GROUP BY i.sequence').bind(sequence).first<RawInvoice>();
  return row ? describeInvoice(row) : null;
}

export type PaymentResult = 'recorded' | 'replayed' | 'conflict' | 'invalid' | 'unavailable';

/**
 * A real staff member asserts that collection/refund already occurred.
 * The caller MUST be Cloudflare Access-authenticated and same-origin (admin
 * middleware). No user-entered payment 'success' callback is trusted.
 */
export async function recordSalesPayment(db: D1Database, input: {
  sequence: number;
  operationKey: string;
  kind: PaymentKind;
  amountMinor: number;
  method: PaymentMethod;
  actor: string;
}): Promise<PaymentResult> {
  if (!Number.isSafeInteger(input.sequence) || input.sequence < 1 ||
      !/^[a-zA-Z0-9_-]{16,100}$/.test(input.operationKey) ||
      !Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1 ||
      !['collected','refunded'].includes(input.kind) ||
      !['cash','cod','bank','mobile_wallet','other'].includes(input.method) ||
      typeof input.actor !== 'string' || !input.actor || input.actor.length > 200) {
    return 'invalid';
  }
  const replay = async (): Promise<PaymentResult | null> => {
    const existing = await db.prepare(
      'SELECT invoice_sequence AS sequence, kind, amount_minor AS amountMinor, method, actor FROM sales_payment_events WHERE operation_key=?',
    ).bind(input.operationKey).first<{
      sequence: number; kind: string; amountMinor: number; method: string; actor: string;
    }>();
    if (!existing) return null;
    return existing.sequence === input.sequence && existing.kind === input.kind &&
           existing.amountMinor === input.amountMinor && existing.method === input.method &&
           existing.actor === input.actor ? 'replayed' : 'conflict';
  };
  const existing = await replay();
  if (existing) return existing;
  try {
    // Staff cannot assert a new collection against a cancelled/returned order.
    // Refund remains allowed for a previously collected payment.
    const row = await db.prepare(
      'SELECT o.status FROM sales_invoices i JOIN orders o ON o.id=i.order_id WHERE i.sequence=?',
    ).bind(input.sequence).first<{ status: string }>();
    if (!row || (input.kind === 'collected' && ['cancelled','returned'].includes(row.status))) {
      return 'invalid';
    }
    await db.prepare(
      `INSERT INTO sales_payment_events(id,operation_key,invoice_sequence,kind,amount_minor,method,actor)
       VALUES(?,?,?,?,?,?,?)`,
    ).bind(crypto.randomUUID(), input.operationKey, input.sequence,
      input.kind, input.amountMinor, input.method, input.actor).run();
    return 'recorded';
  } catch {
    // Repeated requests after an ambiguous timeout must not insert twice.
    return (await replay()) ?? 'unavailable';
  }
}

export function parseTakaToMinor(value: string): number | null {
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}
