import { handle } from '@astrojs/cloudflare/handler';
import { api } from './api';
import { staffEmail } from './server/auth';

// /api/* and /img/* go to Hono; everything else is rendered by Astro.
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Staging is private: every path needs a Cloudflare Access sign-in from
    // an allowed email. Until Access is configured, everything is refused.
    if (env.STAGING_LOCK === '1' && !(await staffEmail(request, env, url.hostname))) {
      return new Response('Private staging site.', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex' },
      });
    }

    // admin.<domain> opens the admin; the storefront lives on the other hosts.
    if (url.hostname.startsWith('admin.') && url.pathname === '/') {
      return Response.redirect(new URL('/admin/orders', url).href, 302);
    }

    const response =
      url.pathname.startsWith('/api/') || url.pathname.startsWith('/img/')
        ? await api.fetch(request, env, ctx)
        : await handle(request, env, ctx);

    if (env.STAGING_LOCK === '1') {
      const headers = new Headers(response.headers);
      headers.set('X-Robots-Tag', 'noindex');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return response;
  },
} satisfies ExportedHandler<Env>;
