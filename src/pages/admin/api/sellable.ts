import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { searchSellable } from '../../../server/admin';

// Live product search for the offline sale form. Admin access is checked by the middleware.
export const GET: APIRoute = async ({ url }) => {
  const q = url.searchParams.get('q')?.slice(0, 120) ?? '';
  const terms = q.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 5);
  const rows = (await Promise.all(terms.map((t) => searchSellable(env.DB, t)))).flat();
  const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
  return Response.json(unique, { headers: { 'Cache-Control': 'private, no-store' } });
};
