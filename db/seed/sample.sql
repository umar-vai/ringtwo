-- SAMPLE data for local development only. Product names, prices and stock
-- are placeholders, not the real Ring Hut catalogue. Real data is imported
-- separately from the old QA database.

DELETE FROM product_categories;
DELETE FROM product_images;
DELETE FROM variants;
DELETE FROM products;
DELETE FROM categories;
DELETE FROM shipping_zones;

-- Placeholder delivery fees, to be confirmed by the owner.
INSERT INTO shipping_zones (code, label, fee_minor, active) VALUES
  ('inside-dhaka', 'ঢাকার ভেতরে', 7000, 1),
  ('outside-dhaka', 'ঢাকার বাইরে', 13000, 1);

INSERT INTO categories (id, slug, name, kind, description, position) VALUES
  ('cat-aqeeq', 'aqeeq', 'Aqeeq', 'stone', 'Deep red and brown agate', 1),
  ('cat-onyx', 'black-onyx', 'Black Onyx', 'stone', 'Dark. Clean. Unmissable.', 2),
  ('cat-zircon', 'zircon', 'Zircon', 'stone', 'Bright stones set in silver', 3),
  ('cat-thumb', 'thumb-band', 'Thumb & Band', 'stone', 'Plain bands and thumb rings', 4),
  ('cat-seljuk', 'seljuk-legacy', 'Seljuk Legacy', 'collection', 'Ottoman and Seljuk patterns', 10);

INSERT INTO products (id, slug, title, description, status, featured, published_at) VALUES
  ('p01', 'sample-aqeeq-signet', 'Sample Aqeeq Signet Ring', 'Sample product for local development.', 'active', 1, '2026-10-01T10:00:00.000Z'),
  ('p02', 'sample-aqeeq-oval', 'Sample Oval Aqeeq Ring', 'Sample product for local development.', 'active', 0, '2026-10-03T10:00:00.000Z'),
  ('p03', 'sample-onyx-square', 'Sample Square Black Onyx Ring', 'Sample product for local development.', 'active', 1, '2026-10-05T10:00:00.000Z'),
  ('p04', 'sample-onyx-tughra', 'Sample Tughra Black Onyx Ring', 'Sample product for local development.', 'active', 1, '2026-10-08T10:00:00.000Z'),
  ('p05', 'sample-onyx-plain', 'Sample Plain Onyx Ring', 'Sample product for local development.', 'active', 0, '2026-10-10T10:00:00.000Z'),
  ('p06', 'sample-zircon-halo', 'Sample Zircon Halo Ring', 'Sample product for local development.', 'active', 1, '2026-10-12T10:00:00.000Z'),
  ('p07', 'sample-zircon-emerald-cut', 'Sample Emerald Cut Zircon Ring', 'Sample product for local development.', 'active', 0, '2026-10-15T10:00:00.000Z'),
  ('p08', 'sample-thumb-ring', 'Sample Silver Thumb Ring', 'Sample product for local development.', 'active', 0, '2026-10-18T10:00:00.000Z'),
  ('p09', 'sample-band-ring', 'Sample Hammered Band', 'Sample product for local development.', 'active', 1, '2026-10-20T10:00:00.000Z'),
  ('p10', 'sample-seljuk-star', 'Sample Seljuk Star Ring', 'Sample product for local development.', 'active', 1, '2026-10-24T10:00:00.000Z'),
  ('p11', 'sample-free-size-band', 'Sample Adjustable Band', 'Sample product for local development.', 'active', 0, '2026-10-26T10:00:00.000Z'),
  ('p12', 'sample-draft-ring', 'Sample Draft Ring (hidden)', 'Draft products never show in the shop.', 'draft', 0, NULL);

INSERT INTO product_categories (product_id, category_id, position) VALUES
  ('p01', 'cat-aqeeq', 0), ('p02', 'cat-aqeeq', 0),
  ('p03', 'cat-onyx', 0), ('p04', 'cat-onyx', 0), ('p04', 'cat-seljuk', 1), ('p05', 'cat-onyx', 0),
  ('p06', 'cat-zircon', 0), ('p07', 'cat-zircon', 0),
  ('p08', 'cat-thumb', 0), ('p09', 'cat-thumb', 0), ('p11', 'cat-thumb', 0),
  ('p10', 'cat-seljuk', 0), ('p10', 'cat-onyx', 1),
  ('p12', 'cat-onyx', 0);

-- Sized products get Turkish sizes 16..26; p11 is Free Size only.
WITH RECURSIVE sizes(n) AS (SELECT 16 UNION ALL SELECT n + 1 FROM sizes WHERE n < 26),
base(id, slug, price) AS (VALUES
  ('p01', 'AQ-SIGNET', 320000), ('p02', 'AQ-OVAL', 280000), ('p03', 'ON-SQUARE', 350000),
  ('p04', 'ON-TUGHRA', 420000), ('p05', 'ON-PLAIN', 250000), ('p06', 'ZR-HALO', 380000),
  ('p07', 'ZR-EMERALD', 400000), ('p08', 'TB-THUMB', 220000), ('p09', 'TB-HAMMER', 190000),
  ('p10', 'SJ-STAR', 450000), ('p12', 'DR-HIDDEN', 300000))
INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock, position)
SELECT b.id || '-' || s.n, b.id, b.slug || '-' || s.n, CAST(s.n AS TEXT),
       b.price + CASE WHEN s.n >= 24 THEN 20000 ELSE 0 END,
       (s.n * length(b.slug)) % 4, s.n
FROM base b CROSS JOIN sizes s;

INSERT INTO variants (id, product_id, sku, ring_size, price_minor, stock, position)
VALUES ('p11-free', 'p11', 'TB-ADJUST-FREE', 'Free Size', 180000, 6, 0);

-- One product on sale, to exercise compare-at prices.
UPDATE variants SET compare_at_minor = price_minor + 50000 WHERE product_id = 'p06';

UPDATE products SET
  min_price_minor = (SELECT MIN(price_minor) FROM variants v WHERE v.product_id = products.id),
  max_price_minor = (SELECT MAX(price_minor) FROM variants v WHERE v.product_id = products.id),
  compare_at_minor = (SELECT MIN(compare_at_minor) FROM variants v WHERE v.product_id = products.id),
  in_stock = EXISTS (SELECT 1 FROM variants v WHERE v.product_id = products.id AND v.stock > 0);
