import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { importLegacyOrders, type WooOrder } from '../../../server/legacy-import';

// Receives up to 100 old WooCommerce orders at a time from the "Old site
// orders" page. Admin access and same-origin are checked by the middleware.
export const POST: APIRoute = async ({ request }) => {
  const body = (await request.json().catch(() => null)) as { orders?: unknown } | null;
  const orders = Array.isArray(body?.orders) ? (body.orders as WooOrder[]) : null;
  if (!orders || orders.length === 0 || orders.length > 100) return Response.json({ error: 'Send 1 to 100 orders at a time.' }, { status: 400 });
  return Response.json(await importLegacyOrders(env.DB, env, orders));
};
