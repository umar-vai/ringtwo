import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';
import { accessEmail, notStaffResponse, sameOrigin, staffEmail } from './server/auth';

export const onRequest = defineMiddleware(async (context, next) => {
  if (!context.url.pathname.startsWith('/admin')) return next();

  const email = await staffEmail(context.request, env, context.url.hostname);
  if (!email) return notStaffResponse(await accessEmail(context.request, env));
  if (context.request.method !== 'GET' && !sameOrigin(context.request)) {
    return new Response('Bad origin', { status: 403 });
  }
  context.locals.staff = email;
  const response = await next();
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('X-Robots-Tag', 'noindex');
  return response;
});
