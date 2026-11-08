import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { buildMetaFeed, type FeedImage, type FeedRow } from '../../server/meta-feed';

// Meta catalog feed. Add this address in Commerce Manager as a scheduled feed.
export const GET: APIRoute = async ({ site }) => {
  const [rows, images] = await Promise.all([
    env.DB.prepare(
      `SELECT v.id AS variantId, p.id AS productId, p.slug, p.title, p.description, v.ring_size AS size,
              v.price_minor AS priceMinor, v.compare_at_minor AS compareAtMinor, v.stock,
              (SELECT c.name FROM product_categories pc JOIN categories c ON c.id = pc.category_id
                WHERE pc.product_id = p.id ORDER BY pc.position LIMIT 1) AS category
         FROM products p JOIN variants v ON v.product_id = p.id
        WHERE p.status = 'active' AND v.retired = 0
        ORDER BY p.published_at DESC, v.position`,
    ).all<FeedRow>(),
    env.DB.prepare('SELECT product_id AS productId, r2_key AS key FROM product_images ORDER BY product_id, position').all<FeedImage>(),
  ]);
  return new Response(buildMetaFeed(site!.origin, rows.results, images.results), {
    headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=300, s-maxage=900' },
  });
};
