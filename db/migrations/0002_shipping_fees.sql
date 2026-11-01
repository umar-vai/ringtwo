-- Delivery fees confirmed by the owner on 2026-11-01. Change them later
-- with an UPDATE (or the admin panel), not by editing this file.
INSERT OR IGNORE INTO `shipping_zones` (`code`, `label`, `fee_minor`, `active`) VALUES
  ('inside-dhaka', 'ঢাকার ভেতরে', 7000, 1),
  ('outside-dhaka', 'ঢাকার বাইরে', 13000, 1);
