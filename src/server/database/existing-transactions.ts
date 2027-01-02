import { isNull, sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/sqlite-core";
import { transactions } from "./schema";

/** Condition on `transactions` for bookings a person has not deleted. Reads use `existingTransactions` instead; an update that is not preceded by such a read needs the condition itself. */
export const notDeleted = isNull(transactions.deleted_at);

/**
 * The bookings that exist for a person: every query reads them instead of the table, which also stores deleted imported bookings so that later imports skip their rows (#507). ESLint rejects direct reads.
 * It keeps the table's name, so selections, conditions and joins use the columns of `transactions`.
 */
export const existingTransactions = new QueryBuilder().select().from(transactions).where(notDeleted).as("transactions");

/** The same bookings in raw SQL, under an alias. */
export function existingTransactionsAs(alias: string) {
  return sql`(SELECT * FROM ${transactions} WHERE deleted_at IS NULL) ${sql.identifier(alias)}`;
}

/**
 * Every stored booking, deleted ones included, for the few reads that need them: an import recognizing its rows and its stated opening balance, checks for taken references and the demo seed.
 * LEFT JOINs to a transfer's counterpart or a trade's cash side use it too: SQLite copies a filtered source there instead of using the index, and a deleted booking is never linked to either.
 */
export const storedTransactions = transactions;
