-- Records which file import created a booking, so a whole import can be undone (#507). Existing bookings keep a NULL import and existing split parts count as a person's: what was imported before this changeset cannot be undone as a whole.
-- The import ID derives from the file's content, so importing the same file again continues its record.
CREATE TABLE `file_imports` (
  id TEXT PRIMARY KEY NOT NULL,
  file_name TEXT NOT NULL,
  imported_at TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE `transactions` ADD COLUMN `import_id` TEXT REFERENCES file_imports(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX `transactions_import` ON `transactions` (`import_id`) WHERE `import_id` IS NOT NULL;
--> statement-breakpoint
-- 1 for parts an import saved; a person's split replaces the parts, which then protect the booking from being undone.
ALTER TABLE `transaction_splits` ADD COLUMN `imported` INTEGER NOT NULL DEFAULT 0 CONSTRAINT transaction_splits_imported CHECK (imported IN (0,1));
