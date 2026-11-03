// Ring sizes. Since 2026-11-03 the shop sells whole US sizes 7 to 13 (plus
// Free Size). Older products were listed in Turkish sizes; the admin "Size
// switch" page moves them over, using the owner's chart below as a hint.

/** The sizes the shop sells, smallest first. */
export const US_SIZES = ['US 7', 'US 8', 'US 9', 'US 10', 'US 11', 'US 12', 'US 13'] as const;
export const FREE_SIZE = 'Free Size';

/** Standard US ring sizes with inner circumference and diameter, for the size guide. */
export const US_CHART = [
  { us: 7, circumferenceMm: 54.4, diameterMm: 17.3 },
  { us: 8, circumferenceMm: 57.0, diameterMm: 18.1 },
  { us: 9, circumferenceMm: 59.5, diameterMm: 18.9 },
  { us: 10, circumferenceMm: 62.1, diameterMm: 19.8 },
  { us: 11, circumferenceMm: 64.6, diameterMm: 20.6 },
  { us: 12, circumferenceMm: 67.2, diameterMm: 21.4 },
  { us: 13, circumferenceMm: 69.7, diameterMm: 22.2 },
] as const;

/** A size the shop sells today: a whole US size 7 to 13, or Free Size. */
export const isShopSize = (label: string) => (US_SIZES as readonly string[]).includes(label) || label === FREE_SIZE;

/** An old Turkish size such as "22". */
export const isTurkishSize = (label: string | null) => label !== null && /^\d{2}$/.test(label);

/**
 * The whole US size an old Turkish size becomes, from the owner's chart.
 * Null when the chart puts it on a half size (e.g. 21 = US 9.5): then a
 * person measures the ring and decides.
 */
export function suggestUsSize(turkish: string): (typeof US_SIZES)[number] | null {
  const row = SIZE_CHART.find((r) => String(r.size) === turkish);
  if (!row || row.us.includes('.')) return null;
  const label = `US ${row.us}`;
  return (US_SIZES as readonly string[]).includes(label) ? (label as (typeof US_SIZES)[number]) : null;
}

/** Sort order for size labels: US sizes, then Free Size, then anything older. */
export function sizeRank(size: string): number {
  if (size.startsWith('US ')) return Number(size.slice(3));
  if (size === FREE_SIZE) return 50;
  return 100 + (Number(size) || 900);
}

// Ring Hut's own Turkish size chart (from the owner's chart image, 2026-11-02).
// Turkish size = inner circumference in mm minus 40. Some US sizes map to two
// Turkish sizes, and some Turkish sizes fall on half US sizes.
export const SIZE_CHART = [
  { size: 16, us: '7.5', circumferenceMm: 56, diameterMm: 17.825 },
  { size: 17, us: '8', circumferenceMm: 57, diameterMm: 18.144 },
  { size: 18, us: '8.5', circumferenceMm: 58, diameterMm: 18.462 },
  { size: 19, us: '9', circumferenceMm: 59, diameterMm: 18.78 },
  { size: 20, us: '9', circumferenceMm: 60, diameterMm: 19.1 },
  { size: 21, us: '9.5', circumferenceMm: 61, diameterMm: 19.417 },
  { size: 22, us: '10', circumferenceMm: 62, diameterMm: 19.735 },
  { size: 23, us: '10', circumferenceMm: 63, diameterMm: 20.054 },
  { size: 24, us: '10.5', circumferenceMm: 64, diameterMm: 20.37 },
  { size: 25, us: '11', circumferenceMm: 65, diameterMm: 20.69 },
  { size: 26, us: '11.5', circumferenceMm: 66, diameterMm: 21.01 },
  { size: 27, us: '12', circumferenceMm: 67, diameterMm: 21.327 },
  { size: 28, us: '12', circumferenceMm: 68, diameterMm: 21.645 },
  { size: 29, us: '12.5', circumferenceMm: 69, diameterMm: 21.963 },
  { size: 30, us: '13', circumferenceMm: 70, diameterMm: 22.28 },
] as const;
