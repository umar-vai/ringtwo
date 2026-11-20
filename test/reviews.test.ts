import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addGalleryItem, deleteGalleryItem, deleteReview, listGallery, listReviews, reorderGallery, saveReview, updateGalleryItem } from '../src/server/reviews';

const db = env.DB;
const base = { location: null, rating: 5, productId: null, imageKey: null, imageWidth: null, imageHeight: null, position: 0 };

describe('reviews', () => {
  it('shows only published reviews on the site, all in the admin', async () => {
    const shown = await saveReview(db, { ...base, name: 'Rafi', body: 'Fits perfectly', published: true });
    await saveReview(db, { ...base, name: 'Hidden', body: 'Draft review', published: false });
    expect((await listReviews(db, { publishedOnly: true })).map((r) => r.name)).toEqual(['Rafi']);
    expect((await listReviews(db)).map((r) => r.name).sort()).toEqual(['Hidden', 'Rafi']);

    await saveReview(db, { ...base, id: shown, name: 'Rafi H.', body: 'Fits perfectly', published: true, rating: 4 });
    expect((await listReviews(db, { publishedOnly: true }))[0]).toMatchObject({ name: 'Rafi H.', rating: 4 });
  });

  it('refuses a rating outside 1 to 5', async () => {
    await expect(saveReview(db, { ...base, rating: 6, name: 'X', body: 'Y', published: true })).rejects.toThrow();
  });

  it('returns the photo key on delete so files can be removed', async () => {
    const id = await saveReview(db, { ...base, name: 'P', body: 'With photo', imageKey: 'reviews/abc123def456', imageWidth: 800, imageHeight: 1000, published: true });
    expect(await deleteReview(db, id)).toBe('reviews/abc123def456');
  });
});

describe('gallery', () => {
  it('adds newest first, reorders, hides and deletes', async () => {
    await addGalleryItem(db, 'gallery/one', 800, 1000, 'one');
    await addGalleryItem(db, 'gallery/two', 800, 1000, 'two');
    let items = await listGallery(db);
    expect(items.map((g) => g.caption)).toEqual(['two', 'one']);

    await reorderGallery(db, [items[1]!.id, items[0]!.id]);
    items = await listGallery(db);
    expect(items.map((g) => g.caption)).toEqual(['one', 'two']);

    await updateGalleryItem(db, items[0]!.id, 'first', false);
    expect((await listGallery(db, { publishedOnly: true })).map((g) => g.caption)).toEqual(['two']);

    expect(await deleteGalleryItem(db, items[1]!.id)).toBe('gallery/two');
  });
});
