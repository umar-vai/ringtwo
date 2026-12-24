import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { NEW_YEAR_PATH } from '../domain/new-year';
import { getCampaign } from '../server/new-year';

const STATIC = ['/', '/shop', '/size-guide', '/delivery', '/returns', '/contact', '/about', '/privacy-policy', '/reviews', '/terms'];

export const GET: APIRoute = async ({ site }) => {
  const base = site!.origin;
  const [products, categories, campaign] = await Promise.all([
    env.DB.prepare("SELECT slug, updated_at AS updated FROM products WHERE status = 'active' ORDER BY published_at DESC").all<{ slug: string; updated: string }>(),
    env.DB.prepare('SELECT slug FROM categories ORDER BY position').all<{ slug: string }>(),
    getCampaign(env.DB),
  ]);
  const urls = [
    ...[...STATIC, ...(campaign.page ? [NEW_YEAR_PATH] : [])].map((p) => `<url><loc>${base}${p}</loc></url>`),
    ...categories.results.map((c) => `<url><loc>${base}/shop?category=${encodeURIComponent(c.slug)}</loc></url>`),
    ...products.results.map((p) => `<url><loc>${base}/product/${encodeURIComponent(p.slug)}</loc><lastmod>${p.updated.slice(0, 10)}</lastmod></url>`),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
};
