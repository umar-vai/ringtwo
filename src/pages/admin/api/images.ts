import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { IMAGE_WIDTHS } from '../../../lib/img';
import { isJpegOrWebp } from '../../../lib/html';
import { addImage } from '../../../server/admin';
import { addGalleryItem } from '../../../server/reviews';

// Receives one photo already resized in the browser to 400/800/1200 px.
// kind=product adds it to a product, kind=gallery to the gallery, and
// kind=review only stores it and returns the key for the review form.
// Admin access and same-origin are checked by the middleware.
const MAX_BYTES = 3 * 1024 * 1024;
const TYPES = new Set(['image/webp', 'image/jpeg']);

export const POST: APIRoute = async ({ request }) => {
  const form = await request.formData();
  const kind = String(form.get('kind') ?? 'product');
  if (!['product', 'gallery', 'review'].includes(kind)) return new Response('Unknown kind', { status: 400 });

  const productId = String(form.get('product') ?? '');
  if (kind === 'product' && !(await env.DB.prepare('SELECT id FROM products WHERE id = ?').bind(productId).first())) {
    return new Response('Unknown product', { status: 400 });
  }

  const files = IMAGE_WIDTHS.map((w) => form.get(`w${w}`));
  if (files.some((f) => !(f instanceof File) || !TYPES.has(f.type) || f.size === 0 || f.size > MAX_BYTES)) {
    return new Response('Each photo must be a WebP or JPEG under 3 MB', { status: 400 });
  }
  const width = Number(form.get('width'));
  const height = Number(form.get('height'));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 50 || height < 50 || width > 4000 || height > 4000) {
    return new Response('Bad image size', { status: 400 });
  }

  // The browser's claimed type can be faked, so look at the bytes themselves.
  const bodies = await Promise.all(files.map((f) => (f as File).arrayBuffer()));
  if (!bodies.every((b) => isJpegOrWebp(new Uint8Array(b, 0, Math.min(12, b.byteLength))))) {
    return new Response('Each photo must be a WebP or JPEG under 3 MB', { status: 400 });
  }

  const id = crypto.randomUUID().slice(0, 12);
  const base = kind === 'product' ? `products/${productId}-${id}` : kind === 'gallery' ? `gallery/${id}` : `reviews/${id}`;
  await Promise.all(
    IMAGE_WIDTHS.map(async (w, i) => {
      const file = files[i] as File;
      await env.MEDIA.put(`${base}-${w}.webp`, bodies[i]!, {
        httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' },
      });
    }),
  );
  const alt = String(form.get('alt') ?? '').slice(0, 200);
  if (kind === 'product') await addImage(env.DB, productId, base, width, height, alt);
  if (kind === 'gallery') await addGalleryItem(env.DB, base, width, height, alt);
  return new Response(JSON.stringify({ key: base, width, height }), { status: 201, headers: { 'content-type': 'application/json' } });
};
