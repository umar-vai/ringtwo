-- Shop by stone tiles and collections. Rename or reorder later in the database,
-- not by editing this file.
INSERT OR IGNORE INTO `categories` (`id`, `slug`, `name`, `kind`, `description`, `position`) VALUES
  ('cat-aqeeq', 'aqeeq', 'Aqeeq', 'stone', 'Deep red and brown agate in 925 silver', 1),
  ('cat-onyx', 'black-onyx', 'Black Onyx', 'stone', 'Dark. Clean. Unmissable.', 2),
  ('cat-zircon', 'zircon', 'Zircon', 'stone', 'Bright stones set in silver', 3),
  ('cat-thumb', 'thumb-band', 'Thumb & Band', 'stone', 'Bands and thumb rings', 4),
  ('cat-seljuk', 'seljuk-legacy', 'Seljuk Legacy', 'collection', 'Ottoman and Seljuk patterns', 10);
