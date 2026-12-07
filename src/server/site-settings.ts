import { getSetting, setSetting } from './notify';

// Analytics IDs entered in admin Settings. Each has a strict format, so a
// value can never break out of the tag it is placed in.
export const ANALYTICS_FIELDS = {
  ga4_id: { label: 'Google Analytics 4 measurement ID', example: 'G-ABC123XYZ9', pattern: /^G-[A-Z0-9]{4,20}$/ },
  gsc_verification: { label: 'Google Search Console verification code', example: 'the content="..." value of the HTML tag', pattern: /^[A-Za-z0-9_-]{10,100}$/ },
  clarity_id: { label: 'Microsoft Clarity project ID', example: 'abcd1234ef', pattern: /^[a-z0-9]{6,20}$/ },
  meta_pixel_id: { label: 'Meta (Facebook) Pixel ID', example: '1254726996127012', pattern: /^\d{10,20}$/ },
} as const;

export type AnalyticsKey = keyof typeof ANALYTICS_FIELDS;
export type Analytics = Partial<Record<AnalyticsKey, string>>;

// Read on every page, so keep a short in-memory copy per Worker instance.
let cache: { at: number; value: Analytics } | null = null;

export async function getAnalytics(db: D1Database): Promise<Analytics> {
  if (cache && Date.now() - cache.at < 60_000) return cache.value;
  const { results } = await db
    .prepare(`SELECT key, value FROM settings WHERE key IN (${Object.keys(ANALYTICS_FIELDS).map(() => '?').join(',')})`)
    .bind(...Object.keys(ANALYTICS_FIELDS))
    .all<{ key: AnalyticsKey; value: string }>();
  const value: Analytics = {};
  for (const r of results) if (r.value && ANALYTICS_FIELDS[r.key]?.pattern.test(r.value)) value[r.key] = r.value;
  cache = { at: Date.now(), value };
  return value;
}

/** Saves one ID; empty clears it. Returns false if the format is wrong. */
export async function saveAnalyticsField(db: D1Database, key: AnalyticsKey, raw: string): Promise<boolean> {
  let value = raw.trim();
  // Accept the whole Search Console tag pasted in, and keep only its code.
  if (key === 'gsc_verification') value = /content="([^"]+)"/.exec(value)?.[1] ?? value;
  if (key === 'ga4_id') value = value.toUpperCase();
  if (key === 'clarity_id') value = value.toLowerCase();
  if (value && !ANALYTICS_FIELDS[key].pattern.test(value)) return false;
  await setSetting(db, key, value);
  cache = null;
  return true;
}

// The scrolling banner at the top of every shop page. One message per line;
// with no lines saved yet the shop shows these.
export const DEFAULT_ANNOUNCEMENTS = ['ক্যাশ অন ডেলিভারি', 'সারা বাংলাদেশে হোম ডেলিভারি', 'আসল ৯২৫ স্টার্লিং সিলভার'];
export const ANNOUNCE_LIMITS = { lines: 8, chars: 120 };
let announceCache: { at: number; value: string[] } | null = null;

/** The banner messages. An empty list means the owner switched the banner off. */
export async function getAnnouncements(db: D1Database): Promise<string[]> {
  if (announceCache && Date.now() - announceCache.at < 60_000) return announceCache.value;
  const raw = await getSetting(db, 'announcements');
  // Hide the retired announcement even when it was previously saved in D1.
  const value = raw === null ? DEFAULT_ANNOUNCEMENTS : (JSON.parse(raw) as string[]).filter(
    (line) => !/^(?:৭ দিনের মধ্যে সাইজ এক্সচেঞ্জ|7[ -]days? size exchange)$/i.test(line.trim().replace(/\s+/g, ' ')),
  );
  announceCache = { at: Date.now(), value };
  return value;
}

/** Saves the banner from a textarea. Returns an error message, or null when saved. */
export async function saveAnnouncements(db: D1Database, text: string): Promise<string | null> {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (lines.length > ANNOUNCE_LIMITS.lines) return `Up to ${ANNOUNCE_LIMITS.lines} messages, one per line.`;
  if (lines.some((l) => l.length > ANNOUNCE_LIMITS.chars)) return `Each message can be up to ${ANNOUNCE_LIMITS.chars} letters.`;
  await setSetting(db, 'announcements', JSON.stringify(lines));
  announceCache = null;
  return null;
}

/**
 * Saves the Meta "test event code" (from Events Manager, Test events tab).
 * While set, server events go to the test view instead of counting as real.
 * Empty clears it. Returns false if the format is wrong.
 */
export async function saveMetaTestCode(db: D1Database, raw: string): Promise<boolean> {
  const value = raw.trim().toUpperCase();
  if (value && !/^TEST[A-Z0-9]{2,20}$/.test(value)) return false;
  await setSetting(db, 'meta_test_event_code', value);
  return true;
}

export { getSetting };
