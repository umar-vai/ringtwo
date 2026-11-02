import { hmacHex } from '../domain/crypto';

// "Sign in with Google" for shoppers (OpenID Connect, code flow with PKCE).
// The session is a signed cookie holding only the customer id and expiry.
// Staff sign in to /admin through Cloudflare Access instead, not here.

export type CustomerAuthEnv = {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  CUSTOMER_SESSION_SECRET?: string;
  PHONE_HASH_SECRET?: string;
};

export const SESSION_COOKIE = 'rh_session';
export const STATE_COOKIE = 'rh_oauth';
const SESSION_DAYS = 30;

export const googleConfigured = (env: CustomerAuthEnv) =>
  Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.CUSTOMER_SESSION_SECRET);

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const sameText = (a: string, b: string) => a.length === b.length && [...a].every((ch, i) => ch === b[i]);

export const emailHash = (env: CustomerAuthEnv, email: string) => hmacHex(env.PHONE_HASH_SECRET, `email:${email.trim().toLowerCase()}`);

/** Only same-site paths are allowed as the place to return to after sign-in. */
export const safeReturnTo = (value: string | null | undefined) =>
  value && /^\/(?!\/)[A-Za-z0-9/_?=&.-]{0,200}$/.test(value) ? value : '/account';

export async function signSession(env: CustomerAuthEnv, customerId: string, now = Date.now()) {
  const exp = Math.floor(now / 1000) + SESSION_DAYS * 86400;
  const payload = `${customerId}.${exp}`;
  return `${payload}.${await hmacHex(env.CUSTOMER_SESSION_SECRET, `session:${payload}`)}`;
}

export async function readSession(env: CustomerAuthEnv, cookie: string | undefined, now = Date.now()): Promise<string | null> {
  if (!cookie || !env.CUSTOMER_SESSION_SECRET) return null;
  const [id, exp, sig] = cookie.split('.');
  if (!id || !exp || !sig || !/^\d+$/.test(exp) || Number(exp) * 1000 < now) return null;
  const expected = await hmacHex(env.CUSTOMER_SESSION_SECRET, `session:${id}.${exp}`);
  return sameText(sig, expected) ? id : null;
}

export const sessionCookie = (value: string, secure: boolean) =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
export const clearCookie = (name: string, secure: boolean, path = '/') => `${name}=; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;

export function readCookie(header: string | null | undefined, name: string) {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

/** Builds the Google sign-in URL and the short lived cookie that guards the return trip. */
export async function startGoogleSignIn(env: CustomerAuthEnv, origin: string, returnTo: string, secure: boolean) {
  const state = randomToken();
  const verifier = randomToken();
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: `${origin}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  const cookieValue = [state, verifier, encodeURIComponent(returnTo)].join('.');
  const cookie = `${STATE_COOKIE}=${cookieValue}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=600${secure ? '; Secure' : ''}`;
  return { url: url.href, cookie };
}

export type GoogleProfile = { sub: string; email: string; name: string };

/**
 * Checks the state, swaps the code for tokens and reads the profile from Google's
 * userinfo endpoint over TLS. Only verified email addresses are accepted.
 */
export async function finishGoogleSignIn(
  env: CustomerAuthEnv,
  origin: string,
  query: { code?: string; state?: string },
  stateCookie: string | undefined,
  fetcher: typeof fetch = fetch,
): Promise<{ ok: true; profile: GoogleProfile; returnTo: string } | { ok: false; reason: string }> {
  const [state, verifier, returnTo] = (stateCookie ?? '').split('.');
  if (!query.code || !query.state || !state || !verifier || !sameText(query.state, state)) return { ok: false, reason: 'state' };
  const tokenRes = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: query.code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: `${origin}/api/auth/google/callback`,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  });
  if (!tokenRes.ok) return { ok: false, reason: 'token' };
  const { access_token } = (await tokenRes.json()) as { access_token?: string };
  if (!access_token) return { ok: false, reason: 'token' };
  const infoRes = await fetcher('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${access_token}` } });
  if (!infoRes.ok) return { ok: false, reason: 'profile' };
  const info = (await infoRes.json()) as { sub?: string; email?: string; email_verified?: boolean; name?: string };
  if (!info.sub || !info.email || info.email_verified !== true) return { ok: false, reason: 'email' };
  return {
    ok: true,
    profile: { sub: info.sub, email: info.email.toLowerCase(), name: (info.name ?? '').slice(0, 120) },
    returnTo: safeReturnTo(decodeURIComponent(returnTo ?? '')),
  };
}

/** Creates the customer on first sign-in, or refreshes their name and email. Returns the id. */
export async function upsertCustomer(db: D1Database, env: CustomerAuthEnv, p: GoogleProfile): Promise<string> {
  const hash = await emailHash(env, p.email);
  const row = await db
    .prepare(
      `INSERT INTO customers (id, google_sub, email, email_hash, name) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (google_sub) DO UPDATE SET email = excluded.email, email_hash = excluded.email_hash,
         name = excluded.name, last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       RETURNING id`,
    )
    .bind(`c_${crypto.randomUUID()}`, p.sub, p.email, hash, p.name)
    .first<{ id: string }>();
  return row!.id;
}

export type SignedInCustomer = { id: string; email: string; emailHash: string; name: string };

export async function currentCustomer(db: D1Database, env: CustomerAuthEnv, cookieHeader: string | null): Promise<SignedInCustomer | null> {
  const id = await readSession(env, readCookie(cookieHeader, SESSION_COOKIE));
  if (!id) return null;
  return db.prepare('SELECT id, email, email_hash AS emailHash, name FROM customers WHERE id = ?').bind(id).first<SignedInCustomer>();
}

export type AccountOrder = { reference: string; status: string; totalMinor: number; createdAt: string; items: string; oldSite: boolean };

/** The customer's orders: new ones placed while signed in, plus old-site orders with the same email. */
export async function accountOrders(db: D1Database, customer: SignedInCustomer): Promise<AccountOrder[]> {
  const [fresh, old] = await db.batch<{ reference: string; status: string; totalMinor: number; createdAt: string; items: string | null }>([
    db
      .prepare(
        `SELECT o.reference, o.status, o.total_minor AS totalMinor, o.created_at AS createdAt,
                (SELECT group_concat(title || COALESCE(' · Size ' || ring_size, ''), ', ') FROM order_lines WHERE order_id = o.id) AS items
         FROM orders o WHERE o.customer_id = ? ORDER BY o.created_at DESC LIMIT 50`,
      )
      .bind(customer.id),
    db
      .prepare(
        `SELECT l.number AS reference, l.status, l.total_minor AS totalMinor, l.created_at AS createdAt,
                (SELECT group_concat(title || COALESCE(' · Size ' || ring_size, ''), ', ') FROM legacy_order_lines WHERE woo_id = l.woo_id) AS items
         FROM legacy_orders l WHERE l.email_hash = ? ORDER BY l.created_at DESC LIMIT 50`,
      )
      .bind(customer.emailHash),
  ]);
  return [
    ...fresh!.results.map((r) => ({ ...r, items: r.items ?? '', oldSite: false })),
    ...old!.results.map((r) => ({ ...r, items: r.items ?? '', oldSite: true })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
