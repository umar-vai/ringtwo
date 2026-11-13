-- Ring weight per size, in milligrams (6.25 g = 6250). Optional.
ALTER TABLE variants ADD COLUMN weight_mg INTEGER CHECK (weight_mg IS NULL OR weight_mg > 0);
--> statement-breakpoint
-- What staff typed in the invoice editor before printing. Display only: it
-- never changes the order, the invoice total or payment records.
CREATE TABLE invoice_edits (
  invoice_sequence INTEGER PRIMARY KEY REFERENCES sales_invoices(sequence) ON DELETE RESTRICT,
  doc TEXT NOT NULL CHECK (json_valid(doc) AND length(doc) <= 20000),
  actor TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
