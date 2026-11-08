// Edge cache for public pages and photos.
//
// Cloudflare does not cache what a Worker returns, so the `s-maxage` headers on
// our pages did nothing on their own. This runs them through the Cache API:
// the first visitor in a city renders the page, everyone after gets it from
// the nearby data centre without touching the Worker code or D1.

// Ad click ids, plus the old WordPress shop filters (filter_size=19,20 and the
// like). This shop ignores them, so they must not make a new cache entry each.
const TRACKING = /^(utm_.+|fbclid|gclid|gbraid|wbraid|msclkid|ttclid|igshid|_ga|_gl|mc_.+|filter_.+|query_type_.+|orderby)$/i;
const ORIGINAL_CC = 'x-origin-cache-control';

/** Same page, ignoring ad click ids, so every ad visitor can hit the cache. */
export function cacheKey(url: URL): Request {
  const clean = new URL(url.href);
  for (const name of [...clean.searchParams.keys()]) if (TRACKING.test(name)) clean.searchParams.delete(name);
  clean.searchParams.sort();
  clean.hash = '';
  return new Request(clean.href, { method: 'GET' });
}

/** Seconds the shared cache may keep a response, or 0 if it must not. */
export function sharedTtl(response: Response): number {
  if (response.status !== 200 || response.headers.has('Set-Cookie')) return 0;
  const cc = response.headers.get('Cache-Control') ?? '';
  if (/(^|,)\s*(private|no-store|no-cache)\b/i.test(cc)) return 0;
  const shared = /s-maxage=(\d+)/i.exec(cc)?.[1];
  if (shared) return Number(shared);
  // Photos are content addressed: fine to keep for long, with a safe upper bound.
  if (/\bimmutable\b/i.test(cc)) return 31_536_000;
  return 0;
}

export function canCache(request: Request): boolean {
  if (request.method !== 'GET') return false;
  // Signed in customers and staff always get fresh, private pages.
  if (request.headers.has('Authorization')) return false;
  // Partial (range) requests are never stored.
  if (request.headers.has('Range')) return false;
  return true;
}

/** Answers from the edge cache, or renders once and stores the result. */
export async function withEdgeCache(
  request: Request,
  ctx: ExecutionContext,
  render: () => Promise<Response>,
  cache: Cache = (caches as unknown as { default: Cache }).default,
): Promise<Response> {
  if (!canCache(request)) return render();
  const key = cacheKey(new URL(request.url));

  const hit = await cache.match(key);
  if (hit) {
    const headers = new Headers(hit.headers);
    const original = headers.get(ORIGINAL_CC);
    headers.delete(ORIGINAL_CC);
    if (original) headers.set('Cache-Control', original);
    headers.set('X-Edge-Cache', 'HIT');
    return new Response(hit.body, { status: hit.status, headers });
  }

  const response = await render();
  const ttl = sharedTtl(response);
  if (!ttl) return response;

  // The stored copy carries a plain max-age so the Cache API keeps it; the
  // visitor still sees the page's own Cache-Control on every response.
  const stored = new Headers(response.headers);
  stored.set(ORIGINAL_CC, response.headers.get('Cache-Control') ?? '');
  stored.set('Cache-Control', `public, max-age=${ttl}`);
  ctx.waitUntil(cache.put(key, new Response(response.clone().body, { status: 200, headers: stored })));

  const headers = new Headers(response.headers);
  headers.set('X-Edge-Cache', 'MISS');
  return new Response(response.body, { status: response.status, headers });
}
