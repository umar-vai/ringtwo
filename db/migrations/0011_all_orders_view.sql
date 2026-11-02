-- One read only list of every order: this shop's orders plus the history
-- imported from the old WooCommerce shop. Old orders get the reference
-- "WC<number>", the id "legacy:<woo id>" (also their encryption context) and
-- the source "old site". Writes still go to `orders` only.
CREATE VIEW `all_orders` AS
SELECT id, reference, status, version, source, subtotal_minor, shipping_minor, discount_minor, total_minor,
       shipping_zone, district_code, customer_cipher, phone_hash, coupon_code, created_at
FROM orders
UNION ALL
SELECT 'legacy:' || woo_id, 'WC' || number,
       CASE status
         WHEN 'completed' THEN 'delivered'
         WHEN 'refunded' THEN 'returned'
         WHEN 'processing' THEN 'confirmed'
         WHEN 'on-hold' THEN 'pending'
         WHEN 'pending' THEN 'pending'
         ELSE 'cancelled'
       END,
       0, 'old site', total_minor - shipping_minor + discount_minor, shipping_minor, discount_minor, total_minor,
       '', district_code, customer_cipher, COALESCE(phone_hash, 'no-phone:' || woo_id), NULL, created_at
FROM legacy_orders;
--> statement-breakpoint
CREATE VIEW `all_order_lines` AS
SELECT l.order_id, l.line_no, l.sku, l.title, l.ring_size, l.quantity, l.unit_price_minor, l.line_total_minor, v.product_id
FROM order_lines l LEFT JOIN variants v ON v.id = l.variant_id
UNION ALL
SELECT 'legacy:' || woo_id, line_no, '', title, ring_size, quantity, line_total_minor / quantity, line_total_minor, product_id
FROM legacy_order_lines;
