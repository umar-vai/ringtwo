// Who may use the admin. Owners come from the ADMIN_EMAILS secret and cannot
// be removed in the admin; everyone else is in the staff table.

export type StaffEnv = { DB?: D1Database; ADMIN_EMAILS?: string };

export const ownerEmails = (env: StaffEnv) =>
  (env.ADMIN_EMAILS ?? '')
    .toLowerCase()
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);

export const isEmail = (v: string) => /^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/.test(v);

// Checked on every admin request, so keep a short copy per Worker instance.
let cache: { at: number; emails: Set<string> } | null = null;

async function staffSet(db: D1Database): Promise<Set<string>> {
  if (cache && Date.now() - cache.at < 60_000) return cache.emails;
  const { results } = await db.prepare('SELECT email FROM staff').all<{ email: string }>();
  cache = { at: Date.now(), emails: new Set(results.map((r) => r.email)) };
  return cache.emails;
}

export async function isStaffEmail(env: StaffEnv, email: string): Promise<boolean> {
  const e = email.toLowerCase();
  if (ownerEmails(env).includes(e)) return true;
  return env.DB ? (await staffSet(env.DB)).has(e) : false;
}

export type StaffMember = { email: string; addedBy: string; createdAt: string };

export async function listStaff(db: D1Database): Promise<StaffMember[]> {
  const { results } = await db
    .prepare('SELECT email, added_by AS addedBy, created_at AS createdAt FROM staff ORDER BY created_at')
    .all<StaffMember>();
  return results;
}

export async function addStaff(env: StaffEnv & { DB: D1Database }, raw: string, by: string): Promise<'added' | 'exists' | 'invalid'> {
  const email = raw.trim().toLowerCase();
  if (!isEmail(email)) return 'invalid';
  if (ownerEmails(env).includes(email)) return 'exists';
  const r = await env.DB.prepare('INSERT OR IGNORE INTO staff (email, added_by) VALUES (?, ?)').bind(email, by).run();
  cache = null;
  return r.meta.changes ? 'added' : 'exists';
}

/** Owners and the person doing it cannot be removed here. */
export async function removeStaff(env: StaffEnv & { DB: D1Database }, raw: string, by: string): Promise<boolean> {
  const email = raw.trim().toLowerCase();
  if (email === by.toLowerCase() || ownerEmails(env).includes(email)) return false;
  const r = await env.DB.prepare('DELETE FROM staff WHERE email = ?').bind(email).run();
  cache = null;
  return r.meta.changes > 0;
}
