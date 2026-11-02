import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';

// The test shop (preview) is open to people but closed to search engines.
export const GET: APIRoute = ({ site }) =>
  new Response(
    (env.ENVIRONMENT === 'production'
      ? ['User-agent: *', 'Disallow: /admin', 'Disallow: /api/', 'Disallow: /checkout', 'Disallow: /order/', 'Disallow: /account', '', `Sitemap: ${site!.origin}/sitemap.xml`, '']
      : ['User-agent: *', 'Disallow: /', '']
    ).join('\n'),
    { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' } },
  );
