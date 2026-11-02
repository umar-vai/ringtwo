import { isStaffEmail } from './staff';

// Staff sign-in is handled by Cloudflare Access in front of /admin. Access
// adds a signed JWT to every request; we verify it here so the admin also
// refuses requests that somehow bypass Access.
//
// Access only proves who the person is. Whether they are staff is decided
// here: the owners in ADMIN_EMAILS (a secret) plus the staff table, which
// admins manage on /admin/team. With neither, nobody is let in.
//
// Env: ACCESS_TEAM_DOMAIN (e.g. ringhut.cloudflareaccess.com), ACCESS_AUD
// (Access application audience tags, comma separated), ADMIN_EMAILS (comma separated).
// ADMIN_DEV_BYPASS=1 is only for local development (.dev.vars).

export type AuthEnv = {
  DB?: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ADMIN_EMAILS?: string;
  ADMIN_DEV_BYPASS?: string;
};

type Jwk = JsonWebKey & { kid: string };
let jwksCache: { domain: string; keys: Jwk[]; at: number } | null = null;

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function keys(domain: string): Promise<Jwk[]> {
  if (jwksCache && jwksCache.domain === domain && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const res = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error('access_certs_unavailable');
  const { keys } = (await res.json()) as { keys: Jwk[] };
  jwksCache = { domain, keys, at: Date.now() };
  return keys;
}

/** Returns the signed-in staff email, or null when the request is not allowed. */
export async function staffEmail(request: Request, env: AuthEnv, hostname: string): Promise<string | null> {
  if (env.ADMIN_DEV_BYPASS === '1' && (hostname === 'localhost' || hostname === '127.0.0.1')) return 'dev@localhost';
  const email = await accessEmail(request, env);
  return email && (await isStaffEmail(env, email)) ? email : null;
}

/** The email Cloudflare Access signed in, staff or not. Null without a valid token. */
export async function accessEmail(request: Request, env: AuthEnv): Promise<string | null> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64url(h))) as { kid: string; alg: string };
    if (header.alg !== 'RS256') return null;
    const jwk = (await keys(env.ACCESS_TEAM_DOMAIN)).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return null;
    const claims = JSON.parse(new TextDecoder().decode(b64url(p))) as { aud: string | string[]; exp: number; iss: string; email?: string };
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    // ACCESS_AUD may list several Access applications (one per hostname group).
    const accepted = env.ACCESS_AUD.split(',').map((a) => a.trim()).filter(Boolean);
    if (!aud.some((a) => accepted.includes(a)) || claims.exp * 1000 < Date.now() || claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
    return claims.email?.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Blocks cross-site form posts to the admin. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  return origin !== null && origin === new URL(request.url).origin;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Shown to a signed-in account that is not staff, with a way to switch account. */
export function notStaffResponse(email: string | null, headers: Record<string, string> = {}): Response {
  const who = email ? `<p>You are signed in as <strong>${escapeHtml(email)}</strong>, which is not on the Ring Hut team list.</p>` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Ring Hut team only</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0b;color:#ececea;font-family:Arial,sans-serif">
<main style="max-width:28rem;padding:24px"><h1 style="font-size:22px">Ring Hut team only</h1>${who}
<p style="color:#9a9ca2;line-height:1.6">Ask an admin to add your email on the admin Team page, then sign in again.</p>
<p><a href="/cdn-cgi/access/logout" style="color:#e2c07c">Sign out and use another account</a></p></main></body></html>`;
  return new Response(html, { status: 403, headers: { 'content-type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex', ...headers } });
}
