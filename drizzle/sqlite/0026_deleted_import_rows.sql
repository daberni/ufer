-- Remembers the rows of file imports whose bookings a person deleted, so later imports skip them (#507). A new table only; no existing row changes.
-- Only the reference a file row derives is kept, a hash without amounts or texts. Deleting the account deletes its entries.
CREATE TABLE `deleted_import_rows` (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reference TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (account_id, reference)
);
