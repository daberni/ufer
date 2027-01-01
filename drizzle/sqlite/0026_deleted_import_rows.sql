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
-- An opening balance from before the account's first sync was stated by a person or a file and not reduced by what was stored before that sync; a sync stores its start as the creation time of the bookings it inserts, and one that reported only a balance booked the opening balance while it ran.
-- One counted into the opening balance when it was older than every booking stored before it, or when it was there, not excluded, before the opening balance was booked. It must not be newer than the first booked balance the bank reported, unless changeset 0017 booked the opening balance, outside any sync, around every stored booking; and one the import itself excluded never counted.
WITH connected AS MATERIALIZED (
  SELECT account_id, MIN(created_at) AS at FROM transactions WHERE created_at IN (SELECT started_at FROM sync_runs) GROUP BY account_id
)
UPDATE `transactions` SET `in_opening_balance`=1
WHERE provider_reference LIKE 'csv:%'
  AND (suppressed_at IS NULL OR suppressed_at<>created_at)
  AND EXISTS (SELECT 1 FROM accounts a WHERE a.id=transactions.account_id AND a.provider<>'manual')
  AND EXISTS (
    SELECT 1 FROM transactions o
    WHERE o.account_id=transactions.account_id AND o.type='opening_balance'
      AND (
        MAX(o.created_at,transactions.created_at)>=COALESCE((SELECT c.at FROM connected c WHERE c.account_id=o.account_id),'')
        OR EXISTS (SELECT 1 FROM sync_runs r WHERE o.created_at BETWEEN r.started_at AND r.finished_at)
      )
      AND (
        transactions.date<=COALESCE((SELECT MIN(s.observed_at) FROM balance_snapshots s WHERE s.account_id=o.account_id AND s.source='sync' AND (s.bank_balance_type IS NULL OR s.bank_balance_type IN ('CLBD','ITBD','PRCD'))),transactions.date)
        OR (transactions.created_at<o.created_at
          AND EXISTS (SELECT 1 FROM connected c WHERE c.account_id=o.account_id AND c.at<=o.created_at)
          AND NOT EXISTS (SELECT 1 FROM sync_runs r WHERE o.created_at BETWEEN r.started_at AND r.finished_at))
      )
      AND CASE WHEN transactions.created_at<o.created_at THEN transactions.suppressed_at IS NULL OR transactions.suppressed_at>=o.created_at ELSE NOT EXISTS (
        SELECT 1 FROM transactions b
        WHERE b.account_id=transactions.account_id AND b.type<>'opening_balance' AND b.date<=transactions.date AND b.created_at<transactions.created_at
          AND NOT (b.provider_reference LIKE 'csv:%' AND (julianday(transactions.created_at)-julianday(b.created_at))*86400<10)
          AND NOT (b.suppressed_at IS NOT NULL AND b.suppressed_at<o.created_at AND b.created_at<o.created_at AND NOT EXISTS (
            SELECT 1 FROM sync_runs r WHERE r.started_at>o.created_at AND r.started_at<transactions.created_at
              AND (r.status='SUCCESS' OR EXISTS (SELECT 1 FROM transactions t WHERE t.created_at=r.started_at AND t.account_id=o.account_id))
          ))
      ) END
  );
