-- Marks imported bookings a person deleted (#507). The row stays stored, so later imports recognize and skip it; a deleted booking is also suppressed, so every balance and report that leaves out excluded bookings leaves it out too.
-- Existing bookings stay as they are; no balance changes.
ALTER TABLE `transactions` ADD COLUMN `deleted_at` TEXT;
