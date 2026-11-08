import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { stockCsv, stockSheet } from '../../server/stock';

// The stock file for Excel: one row per size. Change the "stock" column and
// upload it on the Stock page. Admin access is checked by the middleware.
export const GET: APIRoute = async () => {
  const rows = await stockSheet(env.DB);
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
  return new Response(stockCsv(rows), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="ringhut-stock-${day}.csv"`,
    },
  });
};
