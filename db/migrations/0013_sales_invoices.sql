-- Ring Hut D1 sales invoices. No legacy WooCommerce invoices are renumbered.
-- An invoice records a confirmed sale, NOT verified receipt of COD money.
-- Existing coupon guard permits discounts only with a coupon, but staff may
-- negotiate a lower cash/phone/WhatsApp total. Keep website coupon protection;
-- authenticated manual orders may have an immutable order-level discount.
DROP TRIGGER orders_discount_needs_coupon;
--> statement-breakpoint
CREATE TRIGGER orders_discount_needs_coupon
BEFORE INSERT ON orders
WHEN NEW.discount_minor > 0 AND NEW.coupon_code IS NULL AND NEW.source='website'
BEGIN
  SELECT RAISE(ABORT,'discount_without_coupon');
END;
--> statement-breakpoint

CREATE TABLE sales_invoices (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  source TEXT NOT NULL CHECK(source IN ('website','whatsapp','messenger','direct')),
  total_minor INTEGER NOT NULL CONSTRAINT sales_invoices_total_check CHECK(total_minor >= 0),
  issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX sales_invoices_order_id_unique ON sales_invoices(order_id);
--> statement-breakpoint
CREATE INDEX sales_invoices_issued_idx ON sales_invoices(issued_at);
--> statement-breakpoint
-- Deterministic historical sequence allocation for orders already confirmed
-- before this migration. Original invoice sequence is never reused.
INSERT INTO sales_invoices (order_id, source, total_minor, issued_at)
SELECT o.id, o.source, o.total_minor,
       COALESCE((SELECT MIN(e.created_at) FROM order_events e
                 WHERE e.order_id=o.id AND e.to_status='confirmed'), o.updated_at)
FROM orders o
WHERE EXISTS (SELECT 1 FROM order_events e
              WHERE e.order_id=o.id AND e.to_status='confirmed')
ORDER BY o.created_at, o.id;
--> statement-breakpoint
-- The existing order transition writes one event then changes status in a
-- single D1 batch. This trigger runs atomically with the final status update.
-- Retries/stale transitions cannot mint another invoice.
CREATE TRIGGER sales_invoice_on_confirm
AFTER UPDATE OF status ON orders
WHEN OLD.status='pending' AND NEW.status='confirmed'
BEGIN
  SELECT RAISE(ABORT,'confirmed_order_missing_lines')
  WHERE NOT EXISTS (SELECT 1 FROM order_lines WHERE order_id=NEW.id);
  SELECT RAISE(ABORT,'confirmed_order_missing_event')
  WHERE NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=NEW.id
                    AND e.from_status='pending' AND e.to_status='confirmed');
  INSERT INTO sales_invoices(order_id,source,total_minor)
  VALUES(NEW.id,NEW.source,NEW.total_minor);
END;
--> statement-breakpoint
CREATE TRIGGER sales_invoices_no_update
BEFORE UPDATE ON sales_invoices
BEGIN SELECT RAISE(ABORT,'sales_invoice_immutable'); END;
--> statement-breakpoint
CREATE TRIGGER sales_invoices_no_delete
BEFORE DELETE ON sales_invoices
BEGIN SELECT RAISE(ABORT,'sales_invoice_immutable'); END;
--> statement-breakpoint
-- Existing order source 'direct' covers phone and walk-in. Attribute it
-- without changing the established four-channel checkout/order contract.
CREATE TABLE sales_order_origins (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK(channel IN ('phone','walk_in')),
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
--> statement-breakpoint
CREATE TRIGGER sales_origin_source_guard
BEFORE INSERT ON sales_order_origins
BEGIN
  SELECT RAISE(ABORT,'origin_requires_direct_sale')
  WHERE NOT EXISTS (SELECT 1 FROM orders WHERE id=NEW.order_id AND source='direct');
END;
--> statement-breakpoint
CREATE TRIGGER sales_origin_no_update
BEFORE UPDATE ON sales_order_origins
BEGIN SELECT RAISE(ABORT,'sales_origin_immutable'); END;
--> statement-breakpoint
CREATE TRIGGER sales_origin_no_delete
BEFORE DELETE ON sales_order_origins
BEGIN SELECT RAISE(ABORT,'sales_origin_immutable'); END;
--> statement-breakpoint
-- Verified collection/refunds are independent of order confirmation. No
-- staff action may create a 'paid' record merely by confirming a COD order.
CREATE TABLE sales_payment_events (
  id TEXT PRIMARY KEY NOT NULL,
  operation_key TEXT NOT NULL,
  invoice_sequence INTEGER NOT NULL REFERENCES sales_invoices(sequence) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('collected','refunded')),
  amount_minor INTEGER NOT NULL CONSTRAINT sales_payment_amount_check CHECK(amount_minor > 0),
  method TEXT NOT NULL CHECK(method IN ('cash','cod','bank','mobile_wallet','other')),
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX sales_payment_events_operation_key_unique ON sales_payment_events(operation_key);
--> statement-breakpoint
CREATE INDEX sales_payments_invoice_idx ON sales_payment_events(invoice_sequence);
--> statement-breakpoint
-- Balance constraints enforced inside SQLite's write transaction. Collected
-- amount cannot exceed the invoice and refunds cannot exceed prior receipts.
CREATE TRIGGER sales_payment_balance_guard
BEFORE INSERT ON sales_payment_events
BEGIN
  SELECT RAISE(ABORT,'cannot_collect_cancelled_order')
  WHERE NEW.kind='collected' AND EXISTS (
    SELECT 1 FROM sales_invoices i JOIN orders o ON o.id=i.order_id
    WHERE i.sequence=NEW.invoice_sequence AND o.status IN ('cancelled','returned')
  );
  SELECT RAISE(ABORT,'invoice_overpaid')
  WHERE NEW.kind='collected' AND
    (SELECT COALESCE(SUM(CASE WHEN kind='collected' THEN amount_minor ELSE -amount_minor END),0)
     FROM sales_payment_events WHERE invoice_sequence=NEW.invoice_sequence)
     + NEW.amount_minor >
    (SELECT total_minor FROM sales_invoices WHERE sequence=NEW.invoice_sequence);
  SELECT RAISE(ABORT,'refund_exceeds_paid')
  WHERE NEW.kind='refunded' AND
    (SELECT COALESCE(SUM(CASE WHEN kind='collected' THEN amount_minor ELSE -amount_minor END),0)
     FROM sales_payment_events WHERE invoice_sequence=NEW.invoice_sequence)
    < NEW.amount_minor;
END;
--> statement-breakpoint
CREATE TRIGGER sales_payment_no_update
BEFORE UPDATE ON sales_payment_events
BEGIN SELECT RAISE(ABORT,'payment_event_immutable'); END;
--> statement-breakpoint
CREATE TRIGGER sales_payment_no_delete
BEFORE DELETE ON sales_payment_events
BEGIN SELECT RAISE(ABORT,'payment_event_immutable'); END;
