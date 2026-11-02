export type Coupon = {
  code: string;
  type: 'percent' | 'fixed';
  value: number; // percent 1..90, or poisha for fixed
  minSubtotalMinor: number;
  maxDiscountMinor: number | null;
  categoryId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  usedCount: number;
  oncePerCustomer: boolean;
  active: boolean;
};

export type CouponLine = { lineTotalMinor: number; categoryIds: readonly string[] };

export type CouponProblem = 'not_found' | 'inactive' | 'not_started' | 'expired' | 'used_up' | 'min_subtotal' | 'no_eligible_items' | 'already_used';

/** Shopper-facing messages, shown as they are. */
export const COUPON_MESSAGES: Record<CouponProblem, string> = {
  not_found: 'এই কুপন কোডটি সঠিক নয়।',
  inactive: 'এই কুপনটি এখন চালু নেই।',
  not_started: 'এই কুপনটি এখনো শুরু হয়নি।',
  expired: 'এই কুপনের মেয়াদ শেষ।',
  used_up: 'এই কুপনটি আর ব্যবহার করা যাবে না।',
  min_subtotal: 'এই কুপনের জন্য অর্ডারের পরিমাণ যথেষ্ট নয়।',
  no_eligible_items: 'কার্টের রিংগুলোতে এই কুপন প্রযোজ্য নয়।',
  already_used: 'এই নম্বর থেকে কুপনটি আগেই ব্যবহার করা হয়েছে।',
};

/** Upper case, trimmed; null if it cannot be a code. */
export function normalizeCouponCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const code = input.trim().toUpperCase();
  return /^[A-Z0-9_-]{3,30}$/.test(code) ? code : null;
}

/**
 * Works out the discount for a priced cart. Applies to item prices only,
 * never delivery. With a category set, only items in that category count
 * towards the minimum and get the discount.
 */
export function evaluateCoupon(
  coupon: Coupon | null,
  lines: readonly CouponLine[],
  now: Date = new Date(),
): { ok: true; discountMinor: number } | { ok: false; reason: CouponProblem } {
  if (!coupon) return { ok: false, reason: 'not_found' };
  if (!coupon.active) return { ok: false, reason: 'inactive' };
  const t = now.toISOString();
  if (coupon.startsAt && t < coupon.startsAt) return { ok: false, reason: 'not_started' };
  if (coupon.endsAt && t >= coupon.endsAt) return { ok: false, reason: 'expired' };
  if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) return { ok: false, reason: 'used_up' };

  const eligible = lines
    .filter((l) => !coupon.categoryId || l.categoryIds.includes(coupon.categoryId))
    .reduce((sum, l) => sum + l.lineTotalMinor, 0);
  if (eligible === 0) return { ok: false, reason: 'no_eligible_items' };
  if (eligible < coupon.minSubtotalMinor) return { ok: false, reason: 'min_subtotal' };

  let discount = coupon.type === 'percent' ? Math.floor((eligible * coupon.value) / 100) : coupon.value;
  if (coupon.maxDiscountMinor !== null) discount = Math.min(discount, coupon.maxDiscountMinor);
  discount = Math.min(discount, eligible);
  // Round down to whole Taka so totals stay simple for cash payment.
  discount = Math.floor(discount / 100) * 100;
  if (discount <= 0) return { ok: false, reason: 'no_eligible_items' };
  return { ok: true, discountMinor: discount };
}
