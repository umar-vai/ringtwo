import { isDistrictCode, normalizeBdMobile, type DistrictCode } from './bd';
import { normalizeCouponCode } from './coupon';
import { parseCartLines, type CartLine } from './order';

export type Customer = {
  name: string;
  phone: string; // +8801XXXXXXXXX
  districtCode: DistrictCode;
  address: string;
  note: string;
  /** Optional; for order status emails, and sent to Meta only as a hash. */
  email?: string;
};

export type CheckoutRequest = { customer: Customer; lines: CartLine[]; couponCode?: string };

export type FieldErrors = Partial<Record<'name' | 'phone' | 'districtCode' | 'address' | 'note' | 'email' | 'lines' | 'coupon', string>>;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // Strip control characters and angle brackets, collapse whitespace.
  const text = value
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length <= max ? text : null;
}

/**
 * Validates a COD checkout form. Error messages are in Bangla because they
 * are shown to shoppers as they are. Prices are never part of the request.
 */
export function parseCheckout(input: unknown, opts: { allowNoLines?: boolean } = {}): { ok: true; value: CheckoutRequest } | { ok: false; errors: FieldErrors } {
  const body = (input ?? {}) as Record<string, unknown>;
  const c = (body.customer ?? {}) as Record<string, unknown>;
  const errors: FieldErrors = {};

  const name = cleanText(c.name, 80);
  if (!name || name.length < 2) errors.name = 'আপনার নাম লিখুন';

  const phone = normalizeBdMobile(c.phone);
  if (!phone) errors.phone = 'সঠিক মোবাইল নম্বর দিন, যেমন 01712345678';

  if (!isDistrictCode(c.districtCode)) errors.districtCode = 'জেলা বেছে নিন';

  const address = cleanText(c.address, 300);
  if (!address || address.length < 8) errors.address = 'পূর্ণ ঠিকানা লিখুন (এলাকা, রোড, বাসা)';

  const note = cleanText(c.note ?? '', 300);
  if (note === null) errors.note = 'নোট খুব বড় হয়ে গেছে';

  let email: string | undefined;
  if (typeof c.email === 'string' && c.email.trim() !== '') {
    const e = c.email.trim().toLowerCase();
    if (e.length <= 120 && /^[^\s@<>()[\],;:"]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e)) email = e;
    else errors.email = 'সঠিক ইমেইল দিন, অথবা ঘরটা খালি রাখুন';
  }

  let lines: CartLine[] = [];
  try {
    lines = opts.allowNoLines && Array.isArray(body.lines) && body.lines.length === 0 ? [] : parseCartLines(body.lines);
  } catch {
    errors.lines = 'কার্টে কোনো সমস্যা হয়েছে, আবার চেষ্টা করুন';
  }

  let couponCode: string | undefined;
  if (body.couponCode !== undefined && body.couponCode !== '') {
    couponCode = normalizeCouponCode(body.couponCode) ?? undefined;
    if (!couponCode) errors.coupon = 'এই কুপন কোডটি সঠিক নয়।';
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      customer: { name: name!, phone: phone!, districtCode: c.districtCode as DistrictCode, address: address!, note: note!, ...(email ? { email } : {}) },
      lines,
      ...(couponCode ? { couponCode } : {}),
    },
  };
}
