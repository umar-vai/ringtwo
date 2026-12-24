import { handle } from '@astrojs/cloudflare/handler';
import { api } from './api';
import { accessEmail, notStaffResponse, staffEmail } from './server/auth';
import { isLegacySpamPath } from './lib/legacy-paths';
import { withEdgeCache } from './server/edge-cache';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Strict-Transport-Security': 'max-age=31536000',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Scripts, images and connections only from this site and the analytics
  // services the owner can switch on in Settings. Inline scripts stay allowed
  // because Astro and the analytics snippets use them.
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://connect.facebook.net https://www.clarity.ms https://*.clarity.ms https://static.cloudflareinsights.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://www.facebook.com https://*.google-analytics.com https://*.googletagmanager.com https://*.clarity.ms",
    // The logo story on the home page plays from a blob: see HeroSlider.
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://www.facebook.com https://*.clarity.ms https://cloudflareinsights.com",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
  ].join('; '),
};

function withHeaders(response: Response, extra: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// /api/* and /img/* go to Hono; everything else is rendered by Astro.
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const locked = env.STAGING_LOCK === '1';

    // One address for the shop: www.<domain> forwards to <domain>.
    if (url.hostname.startsWith('www.')) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.href, 301);
    }

    // A locked site (staging, or production before launch) needs a Cloudflare
    // Access sign-in from an allowed email on every path.
    if (locked && !(await staffEmail(request, env, url.hostname))) {
      return notStaffResponse(await accessEmail(request, env), SECURITY_HEADERS);
    }

    if (isLegacySpamPath(url.pathname)) {
      return new Response('Gone', {
        status: 410,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex', ...SECURITY_HEADERS },
      });
    }

    // admin.<domain> opens the admin; the storefront lives on the other hosts.
    if (url.hostname.startsWith('admin.') && url.pathname === '/') {
      return Response.redirect(new URL('/admin/dashboard', url).href, 302);
    }

    // Public pages and photos go through the edge cache. This sits after the
    // lock check above, so a locked site is never served from cache to a
    // visitor who has not signed in. Admin pages are no-store and never cached.
    const response = await withEdgeCache(request, ctx, async () =>
      url.pathname.startsWith('/api/') || url.pathname.startsWith('/img/')
        ? api.fetch(request, env, ctx)
        : handle(request, env, ctx),
    );

    // Only the real shop may be indexed; the open test shop never is.
    const hidden = locked || env.ENVIRONMENT !== 'production';
    return withHeaders(response, hidden ? { ...SECURITY_HEADERS, 'X-Robots-Tag': 'noindex' } : SECURITY_HEADERS);
  },
} satisfies ExportedHandler<Env>;
