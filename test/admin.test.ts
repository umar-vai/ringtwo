import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { saveProduct } from '../src/server/admin';
import { sameOrigin, staffEmail } from '../src/server/auth';
import { addStaff, isStaffEmail, removeStaff } from '../src/server/staff';

const db = env.DB;

describe('admin access', () => {
  const req = (headers: Record<string, string> = {}) => new Request('https://staging.example.com/admin', { headers });

  it('dev bypass works only on localhost', async () => {
    expect(await staffEmail(req(), { ADMIN_DEV_BYPASS: '1' }, 'localhost')).toBe('dev@localhost');
    expect(await staffEmail(req(), { ADMIN_DEV_BYPASS: '1' }, 'staging.example.com')).toBeNull();
  });

  it('refuses requests without a valid Access token', async () => {
    const env = { ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ACCESS_AUD: 'aud' };
    expect(await staffEmail(req(), env, 'staging.example.com')).toBeNull();
    expect(await staffEmail(req({ 'Cf-Access-Jwt-Assertion': 'not.a.jwt' }), env, 'staging.example.com')).toBeNull();
    expect(await staffEmail(req(), {}, 'staging.example.com')).toBeNull();
  });

  it('blocks cross-site posts', () => {
    const post = (origin?: string) =>
      new Request('https://shop.test/admin/settings', { method: 'POST', headers: origin ? { Origin: origin } : {} });
    expect(sameOrigin(post('https://shop.test'))).toBe(true);
    expect(sameOrigin(post('https://evil.test'))).toBe(false);
    expect(sameOrigin(post())).toBe(false);
  });
});

describe('saveProduct', () => {
  beforeEach(async () => {
    await db.batch([
      db.prepare('DELETE FROM stock_movements'),
      db.prepare('DELETE FROM variants WHERE id NOT IN (SELECT variant_id FROM order_lines)'),
      db.prepare("DELETE FROM products WHERE id = 'pa'"),
      db.prepare(`INSERT INTO products (id, slug, title, status) VALUES ('pa','admin-ring','Ring','draft')`),
      db.prepare(`INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock) VALUES ('va','pa','A-20','20',300000,5)`),
    ]);
  });

  const save = (stock: number, stockShown: number, priceMinor = 300000) =>
    saveProduct(db, 'staff@test', { id: 'pa', title: 'Ring', description: '', status: 'active', featured: false }, [
      { id: 'va', priceMinor, compareAtMinor: null, stock, stockShown },
    ]);

  it('applies the stock difference and logs who changed it', async () => {
    await save(8, 5, 350000);
    const v = await db.prepare("SELECT stock, price_minor AS p FROM variants WHERE id='va'").first<{ stock: number; p: number }>();
    expect(v).toEqual({ stock: 8, p: 350000 });
    const m = await db.prepare('SELECT delta, actor FROM stock_movements').first();
    expect(m).toEqual({ delta: 3, actor: 'staff@test' });
    const p = await db.prepare("SELECT status, min_price_minor AS mn, in_stock AS s FROM products WHERE id='pa'").first();
    expect(p).toEqual({ status: 'active', mn: 350000, s: 1 });
  });

  it('keeps a sale that happened while the form was open', async () => {
    await db.prepare("UPDATE variants SET stock = 4 WHERE id='va'").run(); // an order took one
    await save(7, 5); // staff saw 5, typed 7 (+2)
    const v = await db.prepare("SELECT stock FROM variants WHERE id='va'").first<{ stock: number }>();
    expect(v!.stock).toBe(6);
  });

  it('never lets stock go negative', async () => {
    await db.prepare("UPDATE variants SET stock = 0 WHERE id='va'").run();
    await expect(save(0, 5)).rejects.toThrow();
    const v = await db.prepare("SELECT stock FROM variants WHERE id='va'").first<{ stock: number }>();
    expect(v!.stock).toBe(0);
  });
});

describe('admin team', () => {
  const team = { DB: db, ADMIN_EMAILS: 'Owner@Example.com' };
  beforeEach(async () => {
    await db.prepare('DELETE FROM staff').run();
  });

  it('lets owners and added staff in, and nobody when the list is empty', async () => {
    expect(await isStaffEmail(team, 'owner@example.com')).toBe(true);
    expect(await isStaffEmail(team, 'new@example.com')).toBe(false);
    expect(await addStaff(team, ' New@Example.com ', 'owner@example.com')).toBe('added');
    expect(await addStaff(team, 'new@example.com', 'owner@example.com')).toBe('exists');
    expect(await addStaff(team, 'not an email', 'owner@example.com')).toBe('invalid');
    expect(await isStaffEmail(team, 'new@example.com')).toBe(true);
    expect(await isStaffEmail({ DB: db }, 'someone@example.com')).toBe(false);
  });

  it('never removes an owner or yourself', async () => {
    await addStaff(team, 'a@example.com', 'owner@example.com');
    expect(await removeStaff(team, 'owner@example.com', 'a@example.com')).toBe(false);
    expect(await removeStaff(team, 'a@example.com', 'a@example.com')).toBe(false);
    expect(await removeStaff(team, 'a@example.com', 'owner@example.com')).toBe(true);
    expect(await isStaffEmail(team, 'a@example.com')).toBe(false);
  });
});
