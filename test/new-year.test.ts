import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { bannerVisible, campaignProblem, DEFAULT_CAMPAIGN, RING_ART, slugFromInput } from '../src/domain/new-year';
import { getCampaign, pageRings, pickReport, recordPick, saveCampaign } from '../src/server/new-year';

const db = env.DB;
const [first, second] = RING_ART;

beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT INTO products (id, slug, title, description, status, in_stock) VALUES ('a', ?, 'Onyx Ring #028', '', 'active', 1), ('b', ?, 'Hidden Ring #170', '', 'draft', 1)").bind(first!.slug, second!.slug),
    db.prepare(
      `INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock, position) VALUES
       ('a10', 'a', 's1', 'US 10', 630000, 2, 1), ('a9', 'a', 's2', 'US 9', 610000, 1, 2), ('a11', 'a', 's3', 'US 11', 630000, 0, 3), ('b9', 'b', 's4', 'US 9', 500000, 5, 1)`,
    ),
  ]);
});

describe('campaign settings', () => {
  it('starts with the defaults and keeps what staff save', async () => {
    expect(await getCampaign(db)).toEqual(DEFAULT_CAMPAIGN);
    expect(campaignProblem(DEFAULT_CAMPAIGN)).toBeNull();
    await saveCampaign(db, { ...DEFAULT_CAMPAIGN, bannerTitle: 'শুভ নববর্ষ', banner: false });
    expect(await getCampaign(db)).toMatchObject({ bannerTitle: 'শুভ নববর্ষ', banner: false, page: true });
    await saveCampaign(db, DEFAULT_CAMPAIGN);
  });

  it('hides the banner with the page, or after its last day in Dhaka', () => {
    const until = { ...DEFAULT_CAMPAIGN, bannerUntil: '2026-12-31' };
    expect(bannerVisible(until, new Date('2026-12-31T17:59:00Z'))).toBe(true);
    expect(bannerVisible(until, new Date('2026-12-31T18:00:00Z'))).toBe(false);
    expect(bannerVisible({ ...DEFAULT_CAMPAIGN, page: false })).toBe(false);
  });

  it('refuses bad values', () => {
    expect(campaignProblem({ ...DEFAULT_CAMPAIGN, couponPercent: 0 })).toBeTruthy();
    expect(campaignProblem({ ...DEFAULT_CAMPAIGN, bannerTitle: '' })).toBeTruthy();
    expect(campaignProblem({ ...DEFAULT_CAMPAIGN, rings: [{ slug: 'x', name: '', color: 'r', show: true }] })).toBeTruthy();
  });

  it('reads a slug from a product link', () => {
    expect(slugFromInput('https://ringhutbd.com/product/red-ring-235?fbclid=1')).toBe('red-ring-235');
    expect(slugFromInput(' red-ring-235 ')).toBe('red-ring-235');
    expect(slugFromInput('https://ringhutbd.com/shop')).toBeNull();
  });
});

describe('campaign rings', () => {
  it('shows live prices and only published rings and sizes in stock', async () => {
    const rings = await pageRings(db, DEFAULT_CAMPAIGN);
    expect(rings).toHaveLength(1);
    expect(rings[0]).toMatchObject({ id: 'a', code: '028', src: '/new-year-2027/028.webp' });
    expect(rings[0]!.sizes).toEqual([{ v: 'a9', s: 'US 9', p: 610000 }, { v: 'a10', s: 'US 10', p: 630000 }]);
  });

  it('leaves out a ring staff switched off', async () => {
    const rings = DEFAULT_CAMPAIGN.rings.map((r) => ({ ...r, show: r.slug !== first!.slug }));
    expect(await pageRings(db, { ...DEFAULT_CAMPAIGN, rings })).toEqual([]);
  });
});

describe('campaign picks', () => {
  it('prices choices from the database and ignores rings not on sale', async () => {
    expect(await recordPick(db, 'whatsapp', ['a10', 'a10', 'b9', 'nope'])).toBe(true);
    expect(await recordPick(db, 'website', ['b9'])).toBe(false);
    const report = await pickReport(db);
    expect(report).toMatchObject({ whatsapp: 1, website: 0, top: [{ title: 'Onyx Ring #028', n: 2 }] });
    expect(report.latest[0]).toMatchObject({ channel: 'whatsapp', totalMinor: 1260000 });
    expect(report.latest[0]!.items).toHaveLength(2);
  });
});
