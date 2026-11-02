// Downloads the order history of the old WooCommerce shop (read only) to
// local-data/woo/orders.json. Import that file on the admin "Old site orders"
// page: the Worker encrypts customer details with its own key there, so no
// encryption key is ever needed on this computer.
//
//   node scripts/import-woo-orders.mjs
//
// Reads WOO_KEY and WOO_SECRET (a WooCommerce REST key with Read access) from
// local-data/woo.env, which is not in Git.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const OUT = 'local-data/woo';
const ORDERS_JSON = `${OUT}/orders.json`;

function readVars(file) {
  if (!existsSync(file)) return {};
  return Object.fromEntries(
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  );
}

async function fetchOrders() {
  const vars = { ...readVars('local-data/woo.env'), ...process.env };
  const base = (vars.WOO_URL ?? 'https://ringhutbd.com').replace(/\/$/, '');
  if (!vars.WOO_KEY || !vars.WOO_SECRET) throw new Error('Put WOO_KEY and WOO_SECRET in local-data/woo.env first.');
  const authHeader = 'Basic ' + Buffer.from(`${vars.WOO_KEY}:${vars.WOO_SECRET}`).toString('base64');
  const all = [];
  for (let page = 1; ; page++) {
    const url = `${base}/wp-json/wc/v3/orders?per_page=100&page=${page}&status=any&orderby=id&order=asc`;
    const res = await fetch(url, { headers: { authorization: authHeader, accept: 'application/json' } });
    if (!res.ok) throw new Error(`WooCommerce answered ${res.status} on page ${page}: ${(await res.text()).slice(0, 200)}`);
    const batch = await res.json();
    all.push(...batch);
    const pages = Number(res.headers.get('x-wp-totalpages') ?? page);
    console.log(`page ${page}/${pages}: ${all.length} orders`);
    if (page >= pages || batch.length === 0) break;
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(ORDERS_JSON, JSON.stringify(all));
  console.log(`Saved ${all.length} orders to ${ORDERS_JSON}`);
}

await fetchOrders();
