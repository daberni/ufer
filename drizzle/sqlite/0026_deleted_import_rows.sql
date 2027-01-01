-- Remembers the rows of file imports whose bookings a person deleted, so later imports skip them, and which bookings reduced a bank-linked account's opening balance, so deleting one returns exactly that (#507).
-- Only the reference a file row derives is kept, a hash without amounts or texts. Deleting the account deletes its entries.
CREATE TABLE `deleted_import_rows` (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reference TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (account_id, reference)
);
--> statement-breakpoint
ALTER TABLE `transactions` ADD COLUMN `in_opening_balance` INTEGER NOT NULL DEFAULT 0 CONSTRAINT transactions_in_opening_balance CHECK (in_opening_balance IN (0,1));
--> statement-breakpoint
-- Existing file bookings are inferred from the order bookings arrived in; only they can be deleted, so only they need it. Amounts and dates stay as they are.
-- An import saves up to 2000 rows in several statements before it moves the opening balance, so file bookings stored within ten seconds count as one arrival.
-- A booking excluded before the opening balance was booked did not hold it back until the next sync moved it in front of that booking.
-- One counted into the opening balance when it was older than every booking stored before it, or when it was there, not excluded, before the opening balance was booked. It must not be newer than the first balance the bank reported, and one the import itself excluded never counted.
UPDATE `transactions` SET `in_opening_balance`=1
WHERE provider_reference LIKE 'csv:%'
  AND (suppressed_at IS NULL OR suppressed_at<>created_at)
  AND EXISTS (SELECT 1 FROM accounts a WHERE a.id=transactions.account_id AND a.provider<>'manual')
  AND date<=COALESCE((SELECT MIN(s.observed_at) FROM balance_snapshots s WHERE s.account_id=transactions.account_id AND s.source='sync'),date)
  AND EXISTS (
    SELECT 1 FROM transactions o
    WHERE o.account_id=transactions.account_id AND o.type='opening_balance'
      AND CASE WHEN transactions.created_at<o.created_at THEN transactions.suppressed_at IS NULL OR transactions.suppressed_at>=o.created_at ELSE NOT EXISTS (
        SELECT 1 FROM transactions b
        WHERE b.account_id=transactions.account_id AND b.type<>'opening_balance' AND b.date<=transactions.date AND b.created_at<transactions.created_at
          AND NOT (b.provider_reference LIKE 'csv:%' AND (julianday(transactions.created_at)-julianday(b.created_at))*86400<10)
          AND NOT (b.suppressed_at IS NOT NULL AND b.suppressed_at<o.created_at AND b.created_at<o.created_at AND NOT EXISTS (
            SELECT 1 FROM sync_runs r WHERE r.started_at>o.created_at AND r.started_at<transactions.created_at
          ))
      ) END
  );
