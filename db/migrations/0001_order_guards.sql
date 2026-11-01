-- An order line must match the variant exactly as it is in the database at
-- insert time: active product, same price, same SKU. If the price changed
-- between the quote and the write, the whole order batch rolls back.
CREATE TRIGGER `order_lines_price_guard`
BEFORE INSERT ON `order_lines`
BEGIN
  SELECT RAISE(ABORT, 'price_changed')
  WHERE NOT EXISTS (
    SELECT 1 FROM `variants` v
    JOIN `products` p ON p.`id` = v.`product_id`
    WHERE v.`id` = NEW.`variant_id`
      AND p.`status` = 'active'
      AND v.`sku` = NEW.`sku`
      AND v.`price_minor` = NEW.`unit_price_minor`
  );
END;
--> statement-breakpoint
-- Order lines are a financial record and never change after insert.
CREATE TRIGGER `order_lines_no_update`
BEFORE UPDATE ON `order_lines`
BEGIN
  SELECT RAISE(ABORT, 'order_lines_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `order_lines_no_delete`
BEFORE DELETE ON `order_lines`
BEGIN
  SELECT RAISE(ABORT, 'order_lines_immutable');
END;
--> statement-breakpoint
-- Money columns on an order are fixed once written.
CREATE TRIGGER `orders_money_immutable`
BEFORE UPDATE OF `subtotal_minor`, `shipping_minor`, `discount_minor`, `total_minor` ON `orders`
BEGIN
  SELECT RAISE(ABORT, 'order_money_immutable');
END;
