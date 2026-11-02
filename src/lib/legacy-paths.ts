/**
 * The old WordPress site was hacked and Google indexed spam pages under it
 * (e.g. /manga.php?sitemap.xml). This site has no PHP or WordPress paths, so
 * the Worker answers those with 410 Gone, which tells search engines to drop
 * them for good.
 */
export function isLegacySpamPath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  return p.endsWith('.php') || p.startsWith('/wp-') || p.startsWith('/cgi-bin');
}

/**
 * Product links from the old site whose slug differs here (compared after
 * percent-decoding, lower case). Old slug -> current slug.
 */
const PRODUCT_SLUG_MOVES: Record<string, string> = {
  'turk-𐱅𐰇𐰼𐰰-symbolize-black-aqeeq-silver-ring-141': 'tu-rk-symbolize-black-aqeeq-925-silver-ring-for-men-141',
};

export function movedProductSlug(slug: string): string | null {
  let decoded = slug;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    // keep as is
  }
  return PRODUCT_SLUG_MOVES[decoded.toLowerCase()] ?? null;
}
