// New Year 2027 campaign: its defaults and the rules for what staff may change.
// Prices, sizes and stock are never stored here; they come from the catalogue.

export const NEW_YEAR_PATH = '/new-year-2027';

/** Colour groups of the ring finder: red, black, white, green or gold, no stone. */
export const RING_COLORS = { r: 'লাল', k: 'কালো', w: 'সাদা', g: 'সবুজ বা সোনালি', n: 'পাথর ছাড়া' } as const;
export type RingColor = keyof typeof RING_COLORS;

export type CampaignRing = { slug: string; name: string; color: RingColor; show: boolean };
export type CampaignEvent = { day: string; title: string; text: string };
export type Campaign = {
  /** The campaign page opens. When off, its address forwards to the home page. */
  page: boolean;
  /** The yellow banner on the home page. */
  banner: boolean;
  /** Last day of the banner in Dhaka (YYYY-MM-DD), or '' for no end. */
  bannerUntil: string;
  bannerTitle: string;
  bannerText: string;
  bannerButton: string;
  /** Percent on the scratch card and on the member card. Text only: the discount itself is a coupon. */
  couponPercent: number;
  memberPercent: number;
  events: CampaignEvent[];
  rings: CampaignRing[];
};

/**
 * Rings the campaign was designed with. `art` is the picture in
 * public/new-year-2027: a real photo with the background removed, or a full
 * photo when `photo` is set. Rings added later use their product photo.
 */
export const RING_ART: readonly { slug: string; name: string; color: RingColor; art: string; photo?: boolean }[] = [
  { slug: 'black-onyx-stone-silver-ring-20', name: 'ব্ল্যাক অনিক্স', color: 'k', art: '028' },
  { slug: 'black-aqeeq-stone-silver-ring-170', name: 'ব্ল্যাক অনিক্স', color: 'k', art: '170', photo: true },
  { slug: 'red-zircon-stone-925-silver-ring-235', name: 'লাল আকিক', color: 'r', art: '235' },
  { slug: 'ravens-wing-onyx-stone-silver-ring-182', name: 'কালো অনিক্স', color: 'k', art: '182' },
  { slug: 'rectangular-turkish-white-zircon-silver-ring-149', name: 'সাদা জিরকন', color: 'w', art: '149' },
  { slug: 'rectangular-black-zircon-turkish-silver-ring-157', name: 'কালো জিরকন', color: 'k', art: '157' },
  { slug: 'exclusive-design-black-zircon-turkish-silver-ring-161', name: 'কালো জিরকন', color: 'k', art: '161', photo: true },
  { slug: 'solaris-loop-silver-ring-164', name: 'সোলারিস লুপ', color: 'n', art: '164' },
  { slug: 'checker-board-zircon-stone-turkish-silver-ring-156', name: 'দাবার ঘর', color: 'w', art: '156' },
  { slug: 'magma-zircon-stone-silver-ring-178', name: 'ম্যাগমা রেড', color: 'r', art: '178' },
  { slug: 'red-zircon-sone-silver-ring-101', name: 'লাল জিরকন', color: 'r', art: '101', photo: true },
  { slug: 'red-aqeeq-stone-925-silver-ring-242-copy', name: 'লাল আকিক', color: 'r', art: '243' },
  { slug: 'white-zircone-stone-a16', name: 'সাদা জিরকন', color: 'w', art: 'a16', photo: true },
  { slug: 'band-ring-925-silver-a1', name: 'সাদামাটা ব্যান্ড', color: 'n', art: 'a1', photo: true },
  { slug: 'tiger-eye-stone-925-silver-ring-a2', name: 'টাইগার আই', color: 'g', art: 'a2' },
  { slug: 'black-onyx-stone-925-silver-ring-a4-p-4990-s-7-6-2-q3-w5', name: 'কালো অনিক্স', color: 'k', art: 'a4', photo: true },
  { slug: 'black-aqeeq-stone-925-silver-ring-a26', name: 'কালো আকিক', color: 'k', art: 'a26', photo: true },
  { slug: 'white-and-green-zircon-stone-c04', name: 'সাদা আর সবুজ জিরকন', color: 'g', art: 'c04', photo: true },
  { slug: 'black-zircon-stone-a21', name: 'কালো জিরকন', color: 'k', art: 'a21' },
  { slug: 'black-zircon-stone-925-silver-ring-a23', name: 'কালো জিরকন', color: 'k', art: 'a23' },
  { slug: 'black-zircon-stone-silver-ring-152', name: 'কালো জিরকন', color: 'k', art: '152' },
  { slug: 'black-zircon-turkish-silver-ring-154', name: 'কালো জিরকন', color: 'k', art: '154' },
  { slug: 'red-zircon-stone-silver-ring-9', name: 'লাল জিরকন', color: 'r', art: '074' },
  { slug: 'black-zircon-stone-silver-ring-145', name: 'কালো জিরকন', color: 'k', art: '145' },
  { slug: 'red-aqeeq-stone-925-silver-ring-b67', name: 'লাল আকিক', color: 'r', art: 'b67' },
  { slug: 'white-zircon-stone-925-silver-ring-167', name: 'সাদা জিরকন', color: 'w', art: '167', photo: true },
];

/** Pictures used for the zero in 2027, each with its own background. */
export const HERO_ART: readonly [art: string, background: string][] = [
  ['028', '#F5B301'], ['235', '#F2A7A0'], ['156', '#8FD0B4'], ['243', '#FFB067'], ['182', '#E4C9A8'], ['178', '#BFE3F5'], ['152', '#C9B8FF'],
];
/** Shown first in the ring finder, before any filter is chosen. */
export const FIRST_ART: readonly string[] = ['235', '156', 'a2', '178', 'c04', '154', 'b67', 'a1'];
/** Rings that take part in the ring battle. */
export const DUEL_ART: readonly string[] = ['243', '156', '178', 'a2', 'c04', '182', 'b67', 'a23', '235', '161'];

export const DEFAULT_CAMPAIGN: Campaign = {
  page: true,
  banner: true,
  bannerUntil: '',
  bannerTitle: 'নতুন বছর ২০২৭ এর অফার',
  bannerText: 'আংটির লড়াই, ঘষে দেখার কুপন আর মেম্বার কার্ড',
  bannerButton: 'অফার দেখতে এখানে ক্লিক করুন',
  couponPercent: 8,
  memberPercent: 15,
  events: [
    { day: '২৬', title: 'রাত ৯টার লাইভ', text: 'US 10 আর US 11 সাইজের আংটি।' },
    { day: '২৯', title: 'একটাই আছে লাইভ', text: 'যে আংটিগুলোর জোড়া নেই, শুধু সেগুলো।' },
    { day: '৩১', title: 'বছরের শেষ দিন', text: '২০২৬ এর শেষ সূর্য ডোবার আগে শেষ বাছাই।' },
    { day: '১', title: 'প্রথম ছবি', text: 'আংটি পরা ছবি পাঠান, আপনি রাজি থাকলে পেজে দেব।' },
  ],
  rings: RING_ART.map(({ slug, name, color }) => ({ slug, name, color, show: true })),
};

export const CAMPAIGN_LIMITS = { rings: 40, events: 8, name: 40, line: 120 } as const;

/** Bangla digits. */
export const bn = (n: number | string) => String(n).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!);

/** A product slug from a pasted product link or a bare slug; null if it is neither. */
export function slugFromInput(input: string): string | null {
  const m = /(?:^|\/product\/)([a-z0-9][a-z0-9-]{0,150})\/?(?:[?#].*)?$/i.exec(input.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** Checks what staff entered. Returns an error message, or null when it can be saved. */
export function campaignProblem(c: Campaign): string | null {
  const tooLong = [c.bannerTitle, c.bannerText, c.bannerButton, ...c.events.flatMap((e) => [e.title, e.text])].some((t) => t.length > CAMPAIGN_LIMITS.line);
  if (tooLong) return `Each text can be up to ${CAMPAIGN_LIMITS.line} letters.`;
  if (!c.bannerTitle || !c.bannerButton) return 'The banner needs a headline and a button text.';
  if (c.bannerUntil && !/^\d{4}-\d{2}-\d{2}$/.test(c.bannerUntil)) return 'Choose a valid last day for the banner.';
  if ([c.couponPercent, c.memberPercent].some((p) => !Number.isInteger(p) || p < 1 || p > 90)) return 'Percentages must be whole numbers from 1 to 90.';
  if (c.events.length > CAMPAIGN_LIMITS.events || c.events.some((e) => e.day.length > 10)) return 'Check the dates in "What is coming".';
  if (c.rings.length > CAMPAIGN_LIMITS.rings) return `Up to ${CAMPAIGN_LIMITS.rings} rings.`;
  if (c.rings.some((r) => !r.name || r.name.length > CAMPAIGN_LIMITS.name || !(r.color in RING_COLORS))) return 'Every ring needs a short name and a colour.';
  return null;
}

/** Whether the home page shows the banner now. */
export function bannerVisible(c: Campaign, now: Date = new Date()): boolean {
  if (!c.page || !c.banner) return false;
  if (!c.bannerUntil) return true;
  const today = new Date(now.getTime() + 6 * 3600_000).toISOString().slice(0, 10); // Dhaka
  return today <= c.bannerUntil;
}
