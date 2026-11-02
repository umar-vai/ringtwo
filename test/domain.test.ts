import { describe, expect, it } from 'vitest';
import { DISTRICTS, normalizeBdMobile, zoneForDistrict } from '../src/domain/bd';
import { parseCheckout } from '../src/domain/checkout';
import { hmacHex, openCustomer, sealCustomer } from '../src/domain/crypto';
import { formatBdt } from '../src/domain/money';
import { isLegacySpamPath } from '../src/lib/legacy-paths';
import { canTransition, parseCartLines, quoteCart, restocksOn, type PricedVariant } from '../src/domain/order';

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';

describe('bd', () => {
  it('has all 64 districts and only Dhaka is inside-dhaka', () => {
    expect(Object.keys(DISTRICTS)).toHaveLength(64);
    expect(zoneForDistrict('BD-13')).toBe('inside-dhaka');
    expect(zoneForDistrict('BD-10')).toBe('outside-dhaka');
  });

  it('normalises BD mobile numbers, including Bangla digits', () => {
    expect(normalizeBdMobile('01712345678')).toBe('+8801712345678');
    expect(normalizeBdMobile('+880 1712-345678')).toBe('+8801712345678');
    expect(normalizeBdMobile('০১৭১২৩৪৫৬৭৮')).toBe('+8801712345678');
    expect(normalizeBdMobile('01212345678')).toBeNull();
    expect(normalizeBdMobile('1712345678')).toBeNull();
  });
});

describe('money', () => {
  it('formats poisha as Taka', () => {
    expect(formatBdt(320000)).toBe('Tk 3,200');
    expect(formatBdt(12345678)).toBe('Tk 1,23,456.78');
  });
});

describe('cart and quote', () => {
  const v: PricedVariant = { id: 'v1', sku: 'S1', title: 'Ring', ringSize: '20', priceMinor: 300000, stock: 2, active: true };
  const variants = new Map([[v.id, v]]);

  it('rejects client prices, duplicates and silly quantities', () => {
    expect(() => parseCartLines([{ variantId: 'v1', quantity: 0 }])).toThrow();
    expect(() => parseCartLines([{ variantId: 'v1', quantity: 1 }, { variantId: 'v1', quantity: 1 }])).toThrow();
    expect(() => parseCartLines([])).toThrow();
    expect(parseCartLines([{ variantId: 'v1', quantity: 1, priceMinor: 1 }])).toEqual([{ variantId: 'v1', quantity: 1 }]);
  });

  it('prices from the database row, not the request', () => {
    const r = quoteCart([{ variantId: 'v1', quantity: 2 }], variants, 7000);
    expect(r.ok && r.quote).toMatchObject({ subtotalMinor: 600000, shippingMinor: 7000, totalMinor: 607000 });
  });

  it('reports unavailable and short stock per line', () => {
    const r = quoteCart([{ variantId: 'v1', quantity: 3 }, { variantId: 'nope', quantity: 1 }], variants, 7000);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.problems.map((p) => p.reason)).toEqual(['insufficient_stock', 'unavailable']);
  });
});

describe('order status', () => {
  it('only allows forward moves and restocks before shipping', () => {
    expect(canTransition('pending', 'confirmed')).toBe(true);
    expect(canTransition('delivered', 'pending')).toBe(false);
    expect(canTransition('cancelled', 'confirmed')).toBe(false);
    expect(restocksOn('packed', 'cancelled')).toBe(true);
    expect(restocksOn('shipped', 'returned')).toBe(false);
  });
});

describe('checkout form', () => {
  const good = {
    customer: { name: 'Rahim Uddin', phone: '01712345678', districtCode: 'BD-13', address: 'House 5, Road 2, Mirpur' },
    lines: [{ variantId: 'v1', quantity: 1 }],
  };

  it('accepts a valid form and normalises the phone', () => {
    const r = parseCheckout(good);
    expect(r.ok && r.value.customer.phone).toBe('+8801712345678');
  });

  it('returns Bangla field errors', () => {
    const r = parseCheckout({ customer: { name: '', phone: '123', districtCode: 'XX', address: 'x' }, lines: [] });
    expect(r.ok).toBe(false);
    expect(!r.ok && Object.keys(r.errors).sort()).toEqual(['address', 'districtCode', 'lines', 'name', 'phone']);
  });
});

describe('crypto', () => {
  const customer = { name: 'A B', phone: '+8801712345678', districtCode: 'BD-13' as const, address: 'Somewhere 123', note: '' };

  it('round-trips customer data and binds it to the order id', async () => {
    const sealed = await sealCustomer(customer, 'order-1', KEY);
    expect(sealed).not.toContain('8801712345678');
    expect(await openCustomer(sealed, 'order-1', KEY)).toEqual(customer);
    await expect(openCustomer(sealed, 'order-2', KEY)).rejects.toThrow();
  });

  it('refuses to run without proper secrets', async () => {
    await expect(sealCustomer(customer, 'o', undefined)).rejects.toThrow();
    await expect(hmacHex('short', 'x')).rejects.toThrow();
  });
});

describe('legacy spam paths', () => {
  it('flags old WordPress and PHP spam URLs only', () => {
    for (const p of ['/manga.php', '/sushi.php', '/wp-login.php', '/wp-content/uploads/x.jpg', '/xmlrpc.php', '/Manga.PHP']) {
      expect(isLegacySpamPath(p)).toBe(true);
    }
    for (const p of ['/', '/shop', '/product/black-onyx-ring', '/sitemap.xml', '/img/products/a-400.webp', '/about']) {
      expect(isLegacySpamPath(p)).toBe(false);
    }
  });
});

describe('moved product links', async () => {
  const { movedProductSlug } = await import('../src/lib/legacy-paths');
  it('maps the old encoded #141 link to the current one', () => {
    expect(movedProductSlug('turk-%f0%90%b1%85%f0%90%b0%87%f0%90%b0%bc%f0%90%b0%b0-symbolize-black-aqeeq-silver-ring-141')).toBe(
      'tu-rk-symbolize-black-aqeeq-925-silver-ring-for-men-141',
    );
    expect(movedProductSlug('some-other-ring')).toBeNull();
  });
});

describe('checkout email', () => {
  const base = { customer: { name: 'Rahim Uddin', phone: '01712345678', districtCode: 'BD-13', address: 'House 5, Road 2, Mirpur' }, lines: [{ variantId: 'v1', quantity: 1 }] };
  it('is optional and validated', () => {
    expect(parseCheckout(base).ok).toBe(true);
    const ok = parseCheckout({ ...base, customer: { ...base.customer, email: ' Buyer@Gmail.com ' } });
    expect(ok.ok && ok.value.customer.email).toBe('buyer@gmail.com');
    const bad = parseCheckout({ ...base, customer: { ...base.customer, email: 'not-an-email' } });
    expect(!bad.ok && bad.errors.email).toBeTruthy();
  });
});
