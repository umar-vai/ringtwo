// Reviews and gallery photos, entered by staff from real customer messages
// and photos. Only published items appear on the site.

export type Review = {
  id: string;
  name: string;
  location: string | null;
  rating: number | null;
  body: string;
  productId: string | null;
  productTitle: string | null;
  productSlug: string | null;
  imageKey: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  published: number;
  position: number;
  createdAt: string;
};

export type GalleryItem = { id: string; imageKey: string; width: number; height: number; caption: string; published: number; position: number };

export async function listReviews(db: D1Database, opts: { publishedOnly?: boolean; limit?: number } = {}) {
  return (
    await db
      .prepare(
        `SELECT r.id, r.name, r.location, r.rating, r.body, r.product_id AS productId, p.title AS productTitle,
                CASE WHEN p.status = 'active' THEN p.slug END AS productSlug,
                r.image_key AS imageKey, r.image_width AS imageWidth, r.image_height AS imageHeight,
                r.published, r.position, r.created_at AS createdAt
         FROM reviews r LEFT JOIN products p ON p.id = r.product_id
         ${opts.publishedOnly ? 'WHERE r.published = 1' : ''}
         ORDER BY r.position ASC, r.created_at DESC LIMIT ?`,
      )
      .bind(opts.limit ?? 200)
      .all<Review>()
  ).results;
}

export async function listGallery(db: D1Database, opts: { publishedOnly?: boolean } = {}) {
  return (
    await db
      .prepare(
        `SELECT id, image_key AS imageKey, width, height, caption, published, position FROM gallery_items
         ${opts.publishedOnly ? 'WHERE published = 1' : ''} ORDER BY position ASC, created_at DESC LIMIT 300`,
      )
      .all<GalleryItem>()
  ).results;
}

export type ReviewInput = {
  id?: string;
  name: string;
  location: string | null;
  rating: number | null;
  body: string;
  productId: string | null;
  imageKey: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  published: boolean;
  position: number;
};

export async function saveReview(db: D1Database, r: ReviewInput) {
  const values = [r.name, r.location, r.rating, r.body, r.productId, r.imageKey, r.imageWidth, r.imageHeight, r.published ? 1 : 0, r.position];
  if (r.id) {
    await db
      .prepare(
        `UPDATE reviews SET name = ?, location = ?, rating = ?, body = ?, product_id = ?, image_key = ?, image_width = ?,
           image_height = ?, published = ?, position = ? WHERE id = ?`,
      )
      .bind(...values, r.id)
      .run();
    return r.id;
  }
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO reviews (name, location, rating, body, product_id, image_key, image_width, image_height, published, position, id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(...values, id)
    .run();
  return id;
}

/** Deletes a review; returns its photo key so the files can be removed. */
export async function deleteReview(db: D1Database, id: string) {
  const row = await db.prepare('SELECT image_key AS key FROM reviews WHERE id = ?').bind(id).first<{ key: string | null }>();
  await db.prepare('DELETE FROM reviews WHERE id = ?').bind(id).run();
  return row?.key ?? null;
}

export async function addGalleryItem(db: D1Database, key: string, width: number, height: number, caption: string) {
  await db
    .prepare(
      `INSERT INTO gallery_items (id, image_key, width, height, caption, position)
       VALUES (?, ?, ?, ?, ?, COALESCE((SELECT MIN(position) - 1 FROM gallery_items), 0))`,
    )
    .bind(crypto.randomUUID(), key, width, height, caption)
    .run();
}

export async function updateGalleryItem(db: D1Database, id: string, caption: string, published: boolean) {
  await db.prepare('UPDATE gallery_items SET caption = ?, published = ? WHERE id = ?').bind(caption, published ? 1 : 0, id).run();
}

/** Moves a gallery photo one place earlier or later. */
export async function moveGalleryItem(db: D1Database, id: string, dir: -1 | 1) {
  const ids = (await db.prepare('SELECT id FROM gallery_items ORDER BY position ASC, created_at DESC').all<{ id: string }>()).results.map((r) => r.id);
  const i = ids.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  await db.batch(ids.map((x, pos) => db.prepare('UPDATE gallery_items SET position = ? WHERE id = ?').bind(pos, x)));
}

export async function deleteGalleryItem(db: D1Database, id: string) {
  const row = await db.prepare('SELECT image_key AS key FROM gallery_items WHERE id = ?').bind(id).first<{ key: string }>();
  await db.prepare('DELETE FROM gallery_items WHERE id = ?').bind(id).run();
  return row?.key ?? null;
}
