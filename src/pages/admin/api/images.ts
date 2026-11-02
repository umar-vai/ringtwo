import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { IMAGE_WIDTHS } from '../../../lib/img';
import { addImage } from '../../../server/admin';

// Receives one photo already resized in the browser to 400/800/1200 px.
// Admin access and same-origin are checked by the middleware.
const MAX_BYTES = 3 * 1024 * 1024;
const TYPES = new Set(['image/webp', 'image/jpeg']);

export const POST: APIRoute = async ({ request }) => {
  const form = await request.formData();
  const productId = String(form.get('product') ?? '');
  const product = await env.DB.prepare('SELECT id FROM products WHERE id = ?').bind(productId).first();
  if (!product) return new Response('Unknown product', { status: 400 });

  const files = IMAGE_WIDTHS.map((w) => form.get(`w${w}`));
  if (files.some((f) => !(f instanceof File) || !TYPES.has(f.type) || f.size === 0 || f.size > MAX_BYTES)) {
    return new Response('Each photo must be a WebP or JPEG under 3 MB', { status: 400 });
  }
  const width = Number(form.get('width'));
  const height = Number(form.get('height'));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 50 || height < 50 || width > 4000 || height > 4000) {
    return new Response('Bad image size', { status: 400 });
  }

  const base = `products/${productId}-${crypto.randomUUID().slice(0, 12)}`;
  await Promise.all(
    IMAGE_WIDTHS.map((w, i) => {
      const file = files[i] as File;
      return file.arrayBuffer().then((data) => env.MEDIA.put(`${base}-${w}.webp`, data, {
        httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' },
      }));
    }),
  );
  await addImage(env.DB, productId, base, width, height, String(form.get('alt') ?? '').slice(0, 200));
  return new Response(JSON.stringify({ key: base }), { status: 201, headers: { 'content-type': 'application/json' } });
};
