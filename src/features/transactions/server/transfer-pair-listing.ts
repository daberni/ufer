import { existingTransactionsAs, storedTransactions } from "@/server/database/existing-transactions";
import { sql, type SQL } from "drizzle-orm";

/**
 * The bookings a cross-account list shows for the bookings matching `condition` on `t` and `a`: a linked transfer pair is listed once, by its outgoing leg, when either leg matches.
 * The incoming leg of a pair folds into its partner; unpaired bookings list themselves.
 */
export function listedPairBookings(condition: SQL): SQL {
  return sql`
    SELECT DISTINCT CASE WHEN p.id IS NOT NULL AND t.amount_minor>0 THEN p.id ELSE t.id END AS id
    FROM ${existingTransactionsAs("t")}
    JOIN accounts a ON a.id=t.account_id
    LEFT JOIN ${storedTransactions} p ON p.transfer_id=t.transfer_id AND p.id<>t.id
    WHERE ${condition}
  `;
}
