-- Items sold in the shop that are not listed on the website. Staff type the
-- name and price. They never touch variants or stock. Only staff orders may
-- carry them, and like order_lines they never change after insert.
CREATE TABLE order_manual_lines (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  line_no INTEGER NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  ring_size TEXT CHECK (ring_size IS NULL OR length(ring_size) <= 60),
  quantity INTEGER NOT NULL CONSTRAINT order_manual_lines_qty_check CHECK (quantity BETWEEN 1 AND 20),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor > 0),
  line_total_minor INTEGER NOT NULL CONSTRAINT order_manual_lines_total_check CHECK (line_total_minor = quantity * unit_price_minor),
  PRIMARY KEY (order_id, line_no)
);
--> statement-breakpoint
CREATE TRIGGER order_manual_lines_staff_only
BEFORE INSERT ON order_manual_lines
BEGIN
  SELECT RAISE(ABORT, 'manual_line_requires_staff_order')
  WHERE NOT EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND source <> 'website');
END;
--> statement-breakpoint
CREATE TRIGGER order_manual_lines_no_update
BEFORE UPDATE ON order_manual_lines
BEGIN SELECT RAISE(ABORT, 'order_lines_immutable'); END;
--> statement-breakpoint
CREATE TRIGGER order_manual_lines_no_delete
BEFORE DELETE ON order_manual_lines
BEGIN SELECT RAISE(ABORT, 'order_lines_immutable'); END;
--> statement-breakpoint
-- A confirmed sale needs at least one line, listed or manual.
DROP TRIGGER sales_invoice_on_confirm;
--> statement-breakpoint
CREATE TRIGGER sales_invoice_on_confirm
AFTER UPDATE OF status ON orders
WHEN OLD.status='pending' AND NEW.status='confirmed'
BEGIN
  SELECT RAISE(ABORT,'confirmed_order_missing_lines')
  WHERE NOT EXISTS (SELECT 1 FROM order_lines WHERE order_id=NEW.id)
    AND NOT EXISTS (SELECT 1 FROM order_manual_lines WHERE order_id=NEW.id);
  SELECT RAISE(ABORT,'confirmed_order_missing_event')
  WHERE NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=NEW.id
                    AND e.from_status='pending' AND e.to_status='confirmed');
  INSERT INTO sales_invoices(order_id,source,total_minor)
  VALUES(NEW.id,NEW.source,NEW.total_minor);
END;
--> statement-breakpoint
-- Admin order pages read lines from this view, so manual lines appear there too.
DROP VIEW all_order_lines;
--> statement-breakpoint
CREATE VIEW all_order_lines AS
SELECT l.order_id, l.line_no, l.sku, l.title, l.ring_size, l.quantity, l.unit_price_minor, l.line_total_minor, v.product_id
FROM order_lines l LEFT JOIN variants v ON v.id = l.variant_id
UNION ALL
SELECT order_id, line_no, '', title, ring_size, quantity, unit_price_minor, line_total_minor, NULL
FROM order_manual_lines
UNION ALL
SELECT 'legacy:' || woo_id, line_no, '', title, ring_size, quantity, line_total_minor / quantity, line_total_minor, product_id
FROM legacy_order_lines;
