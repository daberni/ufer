import { inArray, sql } from "drizzle-orm";
import { transactions } from "@/server/database/schema";
import { createdCounterpartPrefix, manualEntryPrefix, mappedReferencePrefix } from "@/lib/booking-references";

/** A booking `b` an import created, with its account `a` and, when linked, its counterpart `p` on account `pa`. */
export const importedBookings = sql`transactions b JOIN accounts a ON a.id=b.account_id LEFT JOIN transactions p ON p.transfer_id=b.transfer_id AND p.id<>b.id LEFT JOIN accounts pa ON pa.id=p.account_id`;

/**
 * Why undoing keeps booking `b`, or null when it is deleted. Links automatic pairing or a rule made, categories, texts and exclusion do not keep it; parts the import saved itself do not count as a person's split.
 * Bookings on a bank-linked account stay, and so does one whose counterpart Ufer created on an account connected since, as deleting it would delete the counterpart. A sync that took a booking over replaced its reference, which outlasts the connection.
 */
export const keptReason = sql`CASE
  WHEN a.archived_at IS NOT NULL OR pa.archived_at IS NOT NULL THEN 'archived'
  WHEN a.provider<>'manual' OR (pa.provider<>'manual' AND p.provider_reference LIKE ${`${createdCounterpartPrefix}%`}) THEN 'bank'
  WHEN b.provider_reference NOT LIKE ${`${manualEntryPrefix}%`} AND b.provider_reference NOT LIKE ${`${mappedReferencePrefix}%`} THEN 'bank'
  WHEN EXISTS (SELECT 1 FROM security_trades st WHERE st.settlement_transaction_id=b.id) THEN 'trade'
  WHEN b.transfer_id IS NOT NULL AND (b.transfer_source='manual' OR p.transfer_source='manual') THEN 'linked'
  WHEN EXISTS (SELECT 1 FROM transaction_splits s WHERE s.transaction_id=b.id AND s.imported=0) THEN 'split'
END`;

/** The import's bookings undoing deletes, as a condition on `transactions`. */
export function undoable(importId: string) {
  return inArray(transactions.id, sql`(SELECT b.id FROM ${importedBookings} WHERE b.import_id=${importId} AND ${keptReason} IS NULL)`);
}
