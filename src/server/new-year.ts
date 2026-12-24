import { CAMPAIGN_LIMITS, DEFAULT_CAMPAIGN, RING_ART, type Campaign, type RingColor } from '../domain/new-year';
import { sizeRank } from '../domain/sizes';
import { imgUrl } from '../lib/img';
import { getSetting, setSetting } from './notify';
import { loadPricedVariants } from './orders';

const KEY = 'new_year_2027';
const CAMPAIGN = 'new-year-2027';

/** The campaign as staff saved it, on top of the defaults. */
export async function getCampaign(db: D1Database): Promise<Campaign> {
  const raw = await getSetting(db, KEY);
  if (!raw) return DEFAULT_CAMPAIGN;
  try {
    return { ...DEFAULT_CAMPAIGN, ...(JSON.parse(raw) as Partial<Campaign>) };
  } catch {
    return DEFAULT_CAMPAIGN;
  }
}

export const saveCampaign = (db: D1Database, campaign: Campaign) => setSetting(db, KEY, JSON.stringify(campaign));

export type LiveSize = { variantId: string; size: string; priceMinor: number; stock: number };
export type LiveRing = {
  id: string;
  slug: string;
  title: string;
  active: boolean;
  /** The number staff and customers use, e.g. 235, taken from the product title. */
  code: string;
  imageKey: string | null;
  sizes: LiveSize[];
};

/** Current title, sizes, prices and stock of the given rings. Lookups by unique slug and product id only. */
export async function liveRings(db: D1Database, slugs: string[]): Promise<Map<string, LiveRing>> {
  if (!slugs.length) return new Map();
  const wanted = slugs.slice(0, CAMPAIGN_LIMITS.rings);
  const { results } = await db
    .prepare(
      `SELECT p.id, p.slug, p.title, p.status = 'active' AS active, i.r2_key AS imageKey,
              v.id AS variantId, v.ring_size AS size, v.price_minor AS priceMinor, v.stock
       FROM products p
       LEFT JOIN product_images i ON i.product_id = p.id AND i.position = 0
       LEFT JOIN variants v ON v.product_id = p.id AND v.retired = 0
       WHERE p.slug IN (${wanted.map(() => '?').join(',')})`,
    )
    .bind(...wanted)
    .all<{ id: string; slug: string; title: string; active: number; imageKey: string | null; variantId: string | null; size: string | null; priceMinor: number; stock: number }>();
  const rings = new Map<string, LiveRing>();
  for (const r of results) {
    let ring = rings.get(r.slug);
    if (!ring) {
      const code = /#\s*([A-Za-z0-9]+)/.exec(r.title)?.[1] ?? r.id;
      rings.set(r.slug, (ring = { id: r.id, slug: r.slug, title: r.title, active: Boolean(r.active), code, imageKey: r.imageKey, sizes: [] }));
    }
    // A repeated first photo would repeat every size, so keep each size once.
    if (r.variantId && !ring.sizes.some((s) => s.variantId === r.variantId)) {
      ring.sizes.push({ variantId: r.variantId, size: r.size ?? 'Free Size', priceMinor: r.priceMinor, stock: r.stock });
    }
  }
  for (const ring of rings.values()) ring.sizes.sort((a, b) => sizeRank(a.size) - sizeRank(b.size));
  return rings;
}

/** One ring as the campaign page needs it. */
export type PageRing = {
  id: string;
  code: string;
  name: string;
  title: string;
  slug: string;
  color: RingColor;
  /** File name in public/new-year-2027, when the ring has campaign art. */
  art: string | null;
  src: string;
  /** Fills its tile, instead of standing on a coloured background. */
  photo: boolean;
  imageKey: string | null;
  sizes: { v: string; s: string; p: number }[];
};

/** Rings for the page: chosen by staff, on sale, and only the sizes in stock right now. */
export async function pageRings(db: D1Database, campaign: Campaign): Promise<PageRing[]> {
  const shown = campaign.rings.filter((r) => r.show);
  const live = await liveRings(db, shown.map((r) => r.slug));
  return shown.flatMap((r) => {
    const ring = live.get(r.slug);
    const sizes = ring?.active ? ring.sizes.filter((s) => s.stock > 0) : [];
    const art = RING_ART.find((a) => a.slug === r.slug);
    if (!ring || !sizes.length || (!art && !ring.imageKey)) return [];
    return {
      id: ring.id,
      code: ring.code,
      name: r.name,
      title: ring.title,
      slug: ring.slug,
      color: r.color,
      art: art?.art ?? null,
      src: art ? `/new-year-2027/${art.art}.webp` : imgUrl(ring.imageKey!, 400),
      photo: art ? Boolean(art.photo) : true,
      imageKey: ring.imageKey,
      sizes: sizes.map((s) => ({ v: s.variantId, s: s.size, p: s.priceMinor })),
    };
  });
}

export const CAMPAIGN_CHANNELS = ['whatsapp', 'website'] as const;
export type CampaignChannel = (typeof CAMPAIGN_CHANNELS)[number];
type PickItem = { title: string; size: string | null; priceMinor: number };

/** Saves a choice with names and prices from the database. False when nothing in it is on sale. */
export async function recordPick(db: D1Database, channel: CampaignChannel, variantIds: string[]): Promise<boolean> {
  const priced = await loadPricedVariants(db, [...new Set(variantIds)]);
  const items: PickItem[] = variantIds.flatMap((id) => {
    const v = priced.get(id);
    return v?.active ? [{ title: v.title, size: v.ringSize, priceMinor: v.priceMinor }] : [];
  });
  if (!items.length) return false;
  await db
    .prepare('INSERT INTO campaign_picks (id, campaign, channel, items, item_count, total_minor) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), CAMPAIGN, channel, JSON.stringify(items), items.length, items.reduce((n, i) => n + i.priceMinor, 0))
    .run();
  return true;
}

/** What visitors chose, for the admin. Ranks the newest 2,000 choices so the cost stays flat. */
export async function pickReport(db: D1Database) {
  const [counts, top, latest] = await db.batch([
    db.prepare('SELECT channel, COUNT(*) AS n FROM campaign_picks WHERE campaign = ? GROUP BY channel').bind(CAMPAIGN),
    db
      .prepare(
        `SELECT json_extract(j.value, '$.title') AS title, COUNT(*) AS n
         FROM (SELECT items FROM campaign_picks WHERE campaign = ? ORDER BY created_at DESC LIMIT 2000) p, json_each(p.items) j
         GROUP BY title ORDER BY n DESC, title LIMIT 10`,
      )
      .bind(CAMPAIGN),
    db
      .prepare('SELECT id, channel, items, total_minor AS totalMinor, created_at AS createdAt FROM campaign_picks WHERE campaign = ? ORDER BY created_at DESC LIMIT 30')
      .bind(CAMPAIGN),
  ]);
  const byChannel = new Map((counts!.results as { channel: CampaignChannel; n: number }[]).map((r) => [r.channel, r.n]));
  return {
    whatsapp: byChannel.get('whatsapp') ?? 0,
    website: byChannel.get('website') ?? 0,
    top: top!.results as { title: string; n: number }[],
    latest: (latest!.results as { id: string; channel: CampaignChannel; items: string; totalMinor: number; createdAt: string }[]).map((r) => ({
      ...r,
      items: JSON.parse(r.items) as PickItem[],
    })),
  };
}

