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
