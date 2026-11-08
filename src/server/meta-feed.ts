import { imgUrl } from '../lib/img';

// Product feed for the Meta (Facebook and Instagram) catalog. One item per
// size, with the size id as the item id: the same id the Pixel and the server
// Purchase report, so catalog ads can match shoppers to rings. Meta fetches
// this address on a schedule, so the catalog follows prices and stock by itself.

export type FeedRow = {
  variantId: string;
  productId: string;
  slug: string;
  title: string;
  description: string;
  size: string | null;
  priceMinor: number;
  compareAtMinor: number | null;
  stock: number;
  category: string | null;
};
export type FeedImage = { productId: string; key: string };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (minor: number) => `${(minor / 100).toFixed(2)} BDT`;
const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (name: string, value: string | null | undefined) => (value ? `<g:${name}>${esc(value)}</g:${name}>` : '');

export function buildMetaFeed(origin: string, rows: FeedRow[], images: FeedImage[]): string {
  const byProduct = new Map<string, string[]>();
  for (const i of images) {
    const list = byProduct.get(i.productId) ?? [];
    if (list.length < 10) list.push(`${origin}${imgUrl(i.key, 1200)}`);
    byProduct.set(i.productId, list);
  }
  const items = rows.flatMap((r) => {
    const [main, ...more] = byProduct.get(r.productId) ?? [];
    if (!main || r.priceMinor <= 0) return []; // Meta refuses items with no photo or price
    const onSale = r.compareAtMinor !== null && r.compareAtMinor > r.priceMinor;
    const link = `${origin}/product/${encodeURIComponent(r.slug)}${r.size ? `?size=${encodeURIComponent(r.size)}` : ''}`;
    const description = plain(r.description).slice(0, 5000) || r.title;
    return [
      `<item>${[
        tag('id', r.variantId),
        tag('item_group_id', r.productId),
        tag('title', r.size ? `${r.title} (${r.size})` : r.title),
        tag('description', description),
        tag('link', link),
        tag('image_link', main),
        ...more.map((m) => tag('additional_image_link', m)),
        tag('availability', r.stock > 0 ? 'in stock' : 'out of stock'),
        tag('condition', 'new'),
        tag('price', money(onSale ? r.compareAtMinor! : r.priceMinor)),
        onSale ? tag('sale_price', money(r.priceMinor)) : '',
        tag('brand', 'Ring Hut BD'),
        tag('size', r.size),
        tag('product_type', r.category),
      ].join('')}</item>`,
    ];
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>Ring Hut BD</title><link>${origin}</link><description>Ring Hut BD products</description>\n${items.join('\n')}\n</channel></rss>\n`;
}
