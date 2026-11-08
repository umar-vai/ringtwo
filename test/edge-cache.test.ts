import { describe, expect, it } from 'vitest';
import { cacheKey, sharedTtl, withEdgeCache } from '../src/server/edge-cache';

// A tiny in memory stand in for the Cache API.
function fakeCache(): Cache {
  const store = new Map<string, Response>();
  return {
    match: async (r: Request) => store.get(r.url)?.clone(),
    put: async (r: Request, res: Response) => void store.set(r.url, res),
  } as unknown as Cache;
}
const ctx = () => {
  const pending: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => void pending.push(p), done: () => Promise.all(pending) } as unknown as ExecutionContext & { done: () => Promise<unknown> };
};
const page = (cc: string, extra: Record<string, string> = {}) => () => Promise.resolve(new Response('<html>', { headers: { 'Cache-Control': cc, ...extra } }));

describe('edge cache key', () => {
  it('ignores ad click ids so every ad visitor shares one copy', () => {
    const a = cacheKey(new URL('https://ringhutbd.com/shop?category=aqeeq&fbclid=abc&utm_source=fb'));
    const b = cacheKey(new URL('https://ringhutbd.com/shop?category=aqeeq'));
    expect(a.url).toBe(b.url);
    expect(cacheKey(new URL('https://ringhutbd.com/shop?category=zircon')).url).not.toBe(b.url);
    // Old WordPress filter links all share one copy too.
    const wp = cacheKey(new URL('https://ringhutbd.com/shop?category=aqeeq&filter_size=19,20&query_type_size=or'));
    expect(wp.url).toBe(b.url);
  });
});

describe('what may be cached', () => {
  it('uses s-maxage and refuses private, no-store and cookie setting responses', () => {
    expect(sharedTtl(new Response('x', { headers: { 'Cache-Control': 'public, max-age=0, s-maxage=120' } }))).toBe(120);
    expect(sharedTtl(new Response('x', { headers: { 'Cache-Control': 'private, no-store' } }))).toBe(0);
    expect(sharedTtl(new Response('x', { headers: { 'Cache-Control': 'no-store' } }))).toBe(0);
    expect(sharedTtl(new Response('x', { headers: { 'Cache-Control': 'public, s-maxage=60', 'Set-Cookie': 'a=1' } }))).toBe(0);
    expect(sharedTtl(new Response('x', { status: 404, headers: { 'Cache-Control': 'public, s-maxage=60' } }))).toBe(0);
    expect(sharedTtl(new Response('x'))).toBe(0);
  });
});

describe('withEdgeCache', () => {
  it('renders once, then serves the stored page with its own Cache-Control', async () => {
    const cache = fakeCache();
    const c = ctx();
    let renders = 0;
    const render = () => (renders++, page('public, max-age=0, s-maxage=120')());
    const first = await withEdgeCache(new Request('https://ringhutbd.com/?fbclid=1'), c, render, cache);
    await c.done();
    expect(first.headers.get('X-Edge-Cache')).toBe('MISS');
    const second = await withEdgeCache(new Request('https://ringhutbd.com/?fbclid=2'), c, render, cache);
    expect(renders).toBe(1);
    expect(second.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(second.headers.get('Cache-Control')).toBe('public, max-age=0, s-maxage=120');
    expect(await second.text()).toBe('<html>');
  });

  it('never stores private pages, posts or requests with credentials', async () => {
    const cache = fakeCache();
    const c = ctx();
    let renders = 0;
    const render = () => (renders++, page('private, no-store')());
    await withEdgeCache(new Request('https://ringhutbd.com/account'), c, render, cache);
    await withEdgeCache(new Request('https://ringhutbd.com/account'), c, render, cache);
    expect(renders).toBe(2);

    const cacheable = () => (renders++, page('public, s-maxage=60')());
    await withEdgeCache(new Request('https://ringhutbd.com/api/x', { method: 'POST' }), c, cacheable, cache);
    await withEdgeCache(new Request('https://ringhutbd.com/p', { headers: { Authorization: 'Bearer t' } }), c, cacheable, cache);
    await c.done();
    const after = await withEdgeCache(new Request('https://ringhutbd.com/p'), c, cacheable, cache);
    expect(after.headers.get('X-Edge-Cache')).toBe('MISS');
  });
});
