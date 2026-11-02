-- A redemption is only valid if, at the moment the order is written, the
-- coupon is active and in date, and the discount matches the order exactly.
CREATE TRIGGER `coupon_redemptions_guard`
BEFORE INSERT ON `coupon_redemptions`
BEGIN
  SELECT RAISE(ABORT, 'coupon_invalid')
  WHERE NOT EXISTS (
    SELECT 1 FROM `coupons` c
    WHERE c.`code` = NEW.`coupon_code`
      AND c.`active` = 1
      AND (c.`starts_at` IS NULL OR c.`starts_at` <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND (c.`ends_at` IS NULL OR c.`ends_at` > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  SELECT RAISE(ABORT, 'coupon_discount_mismatch')
  WHERE NOT EXISTS (
    SELECT 1 FROM `orders` o
    WHERE o.`id` = NEW.`order_id`
      AND o.`coupon_code` = NEW.`coupon_code`
      AND o.`discount_minor` = NEW.`discount_minor`
      AND NEW.`discount_minor` BETWEEN 1 AND o.`subtotal_minor`
  );
END;
--> statement-breakpoint
-- Orders never get a discount without a matching redemption row.
CREATE TRIGGER `orders_discount_needs_coupon`
BEFORE INSERT ON `orders`
WHEN NEW.`discount_minor` > 0 AND NEW.`coupon_code` IS NULL
BEGIN
  SELECT RAISE(ABORT, 'discount_without_coupon');
END;
