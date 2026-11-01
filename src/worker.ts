import { handle } from '@astrojs/cloudflare/handler';
import { api } from './api';

// /api/* and /img/* go to Hono; everything else is rendered by Astro.
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/') || pathname.startsWith('/img/')) {
      return api.fetch(request, env, ctx);
    }
    return handle(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
