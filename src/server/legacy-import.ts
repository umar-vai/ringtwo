import { isDistrictCode, normalizeBdMobile } from '../domain/bd';
import { hmacHex, sealCustomer } from '../domain/crypto';
import type { Customer } from '../domain/checkout';

// Turns orders from the WooCommerce REST API (/wc/v3/orders) into rows of
// legacy_orders / legacy_order_lines. Runs inside the Worker so customer
// details are encrypted with this environment's own key. Re-importing an
// order replaces it, so running the import twice never duplicates anything.

type WooItem = { product_id?: number; name?: string; quantity?: number; total?: string; meta_data?: { key?: string; display_key?: string; value?: unknown; display_value?: unknown }[] };
type WooAddress = Partial<Record<'first_name' | 'last_name' | 'phone' | 'email' | 'state' | 'address_1' | 'address_2' | 'city', string>>;
export type WooOrder = {
  id: number;
  number?: string;
  status?: string;
  total?: string;
  shipping_total?: string;
  discount_total?: string;
  payment_method?: string;
  payment_method_title?: string;
  date_created_gmt?: string;
  customer_note?: string;
  billing?: WooAddress;
  shipping?: WooAddress;
  line_items?: WooItem[];
};

export type ImportEnv = { CUSTOMER_DATA_KEY?: string; PHONE_HASH_SECRET?: string };

const minor = (v: unknown) => Math.round(Number.parseFloat(String(v ?? '0')) * 100) || 0;
const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function lineSize(item: WooItem): string | null {
  const meta = (item.meta_data ?? []).find((m) => /size/i.test(m.key ?? '') || /size/i.test(m.display_key ?? ''));
  return meta ? clean(meta.display_value ?? meta.value, 20) || null : null;
}

/** Statements for one old order, or null for drafts and malformed rows. */
export async function legacyOrderStatements(db: D1Database, env: ImportEnv, o: WooOrder): Promise<D1PreparedStatement[] | null> {
  if (!Number.isInteger(o?.id) || o.id <= 0 || o.status === 'checkout-draft' || o.status === 'trash') return null;
  const b = o.billing ?? {};
  const s = o.shipping ?? {};
  const phone = normalizeBdMobile(b.phone || s.phone || '');
  const email = clean(b.email, 120).toLowerCase();
  const state = s.state || b.state;
  const district = isDistrictCode(state) ? state : null;
  const customer = {
    name: clean(`${b.first_name ?? ''} ${b.last_name ?? ''}`, 80) || clean(`${s.first_name ?? ''} ${s.last_name ?? ''}`, 80),
    phone: phone ?? clean(b.phone, 30),
    districtCode: district ?? '',
    address: clean([s.address_1 || b.address_1, s.address_2 || b.address_2, s.city || b.city].filter(Boolean).join(', '), 250),
    note: clean(o.customer_note, 500),
    ...(email ? { email } : {}),
  } as Customer;
  const cipher = await sealCustomer(customer, `legacy:${o.id}`, env.CUSTOMER_DATA_KEY);
  const phoneHash = phone ? await hmacHex(env.PHONE_HASH_SECRET, phone) : null;
  const emailHash = email ? await hmacHex(env.PHONE_HASH_SECRET, `email:${email}`) : null;
  const created = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(o.date_created_gmt ?? '') ? `${o.date_created_gmt}Z` : new Date().toISOString();

  return [
    db.prepare('DELETE FROM legacy_order_lines WHERE woo_id = ?').bind(o.id),
    db
      .prepare(
        `INSERT OR REPLACE INTO legacy_orders (woo_id, number, status, total_minor, shipping_minor, discount_minor,
           payment_method, district_code, customer_cipher, phone_hash, email_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        o.id,
        clean(o.number ?? o.id, 20),
        clean(o.status, 30),
        minor(o.total),
        minor(o.shipping_total),
        minor(o.discount_total),
        clean(o.payment_method_title || o.payment_method, 60),
        district,
        cipher,
        phoneHash,
        emailHash,
        created,
      ),
    ...(o.line_items ?? []).slice(0, 50).map((item, i) =>
      db
        .prepare(
          `INSERT INTO legacy_order_lines (woo_id, line_no, product_id, title, ring_size, quantity, line_total_minor)
           VALUES (?, ?, (SELECT id FROM products WHERE legacy_woo_id = ?), ?, ?, ?, ?)`,
        )
        .bind(o.id, i + 1, Number(item.product_id) || 0, clean(item.name, 200) || 'Ring', lineSize(item), Math.max(1, Number(item.quantity) || 1), minor(item.total)),
    ),
  ];
}

/** Imports a batch of old orders. Returns how many were imported and skipped. */
export async function importLegacyOrders(db: D1Database, env: ImportEnv, orders: WooOrder[]) {
  let imported = 0;
  let skipped = 0;
  const stmts: D1PreparedStatement[] = [];
  for (const o of orders) {
    const s = await legacyOrderStatements(db, env, o);
    if (s) {
      stmts.push(...s);
      imported++;
    } else skipped++;
  }
  if (stmts.length) await db.batch(stmts);
  return { imported, skipped };
}
