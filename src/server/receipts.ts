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

/** Continues the old shop's numbering: invoice sequence 1 is RH540. */
export const INVOICE_NUMBER_START = 540;
export function invoiceNumber(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('invalid_sequence');
  return 'RH' + (INVOICE_NUMBER_START - 1 + sequence);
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

export async function listSalesInvoices(db: D1Database, group: SalesGroup, page = 1) {
  const safePage = Number.isSafeInteger(page) && page > 0 && page <= 1000 ? page : 1;
  const rows = await db.prepare(
    query + `WHERE ${group === 'website' ? "i.source='website'" : "i.source<>'website'"}
    GROUP BY i.sequence ORDER BY i.sequence DESC LIMIT 30 OFFSET ?`,
  ).bind((safePage - 1) * 30).all<RawInvoice>();
  return rows.results.map(describeInvoice);
}

export async function salesInvoiceStats(db: D1Database) {
  const result = await db.prepare(
    `SELECT CASE WHEN i.source='website' THEN 'website' ELSE 'offline' END AS salesGroup,
            COUNT(*) AS invoices,
            COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','returned') THEN i.total_minor ELSE 0 END),0) AS bookedMinor,
            SUM(o.status NOT IN ('cancelled','returned')) AS kept
     FROM sales_invoices i JOIN orders o ON o.id=i.order_id
     GROUP BY salesGroup`,
  ).all<{ salesGroup: SalesGroup; invoices: number; bookedMinor: number; kept: number }>();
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

/**
 * The printable invoice as plain text pieces. Built from the order, then
 * optionally replaced by what staff typed in the invoice editor. Display only:
 * an edit never changes the order, the invoice total or payment records.
 */
export type InvoiceLine = { description: string; size: string; weight: string; qty: string; amount: string };
export type InvoiceTotal = { label: string; value: string };
export type InvoiceDoc = {
  fields: Record<InvoiceField, string>;
  lines: InvoiceLine[];
  totals: InvoiceTotal[];
  notes: string[];
};
export const INVOICE_FIELDS = [
  'address', 'website', 'orderDate', 'invoiceDate', 'invoiceNo', 'orderNo',
  'customerName', 'customerPhone', 'customerAddress', 'signature',
] as const;
export type InvoiceField = (typeof INVOICE_FIELDS)[number];

const MAX_ROWS = 30;
const clean = (value: unknown, max = 400): string | null => {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  return value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
};
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const rows = <T>(value: unknown, read: (row: Record<string, unknown>) => T | null): T[] | null => {
  if (!Array.isArray(value) || value.length > MAX_ROWS) return null;
  const out: T[] = [];
  for (const raw of value) {
    const row = record(raw);
    const parsed = row ? read(row) : null;
    if (!parsed) return null;
    out.push(parsed);
  }
  return out;
};

/** Validates editor input. Returns null for anything malformed. */
export function parseInvoiceDoc(input: unknown): InvoiceDoc | null {
  let data: unknown = input;
  if (typeof input === 'string') {
    if (input.length > 20000) return null;
    try { data = JSON.parse(input); } catch { return null; }
  }
  const doc = record(data);
  const rawFields = record(doc?.fields);
  if (!doc || !rawFields) return null;
  const fields = {} as Record<InvoiceField, string>;
  for (const key of INVOICE_FIELDS) {
    const v = clean(rawFields[key] ?? '');
    if (v === null) return null;
    fields[key] = v;
  }
  const lines = rows(doc.lines, (r) => {
    const l = {
      description: clean(r.description), size: clean(r.size, 60), weight: clean(r.weight, 60),
      qty: clean(r.qty, 20), amount: clean(r.amount, 40),
    };
    return Object.values(l).every((v) => v !== null) ? l as InvoiceLine : null;
  });
  const totals = rows(doc.totals, (r) => {
    const label = clean(r.label, 60), value = clean(r.value, 40);
    return label !== null && value !== null ? { label, value } : null;
  });
  if (!lines || !totals || !Array.isArray(doc.notes) || doc.notes.length > MAX_ROWS) return null;
  const notes = doc.notes.map((n) => clean(n, 600));
  if (notes.some((n) => n === null)) return null;
  return { fields, lines, totals, notes: (notes as string[]).filter(Boolean) };
}

export async function getInvoiceEdit(db: D1Database, sequence: number) {
  const row = await db.prepare(
    'SELECT doc, actor, updated_at AS updatedAt FROM invoice_edits WHERE invoice_sequence=?',
  ).bind(sequence).first<{ doc: string; actor: string; updatedAt: string }>();
  const doc = row ? parseInvoiceDoc(row.doc) : null;
  return row && doc ? { doc, actor: row.actor, updatedAt: row.updatedAt } : null;
}

export async function saveInvoiceEdit(db: D1Database, sequence: number, doc: InvoiceDoc, actor: string) {
  await db.prepare(
    `INSERT INTO invoice_edits(invoice_sequence, doc, actor, updated_at)
     VALUES(?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(invoice_sequence) DO UPDATE SET doc=excluded.doc, actor=excluded.actor, updated_at=excluded.updated_at`,
  ).bind(sequence, JSON.stringify(doc), actor).run();
}

export async function clearInvoiceEdit(db: D1Database, sequence: number) {
  await db.prepare('DELETE FROM invoice_edits WHERE invoice_sequence=?').bind(sequence).run();
}
