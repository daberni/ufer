import { and, eq, sql } from "drizzle-orm";
import { storedTransactions } from "@/server/database/existing-transactions";
import type { DatabaseTransaction } from "@/server/database/connection";
import { transactions } from "@/server/database/schema";
import { mappedReferencePrefix } from "@/lib/booking-references";
import { contentReference } from "@/lib/import-reference";
import { dissolveLink } from "./transfer-link-repository";
import type { Subject } from "./transfer-subjects";

/**
 * The reference an import derives for the booking's row. The retired fixed-column import's own references never recur, so its bookings are recognized by content.
 * Identical rows differ by their occurrence, so each deleted twin takes the first one no other booking has.
 */
async function rowReference(tx: DatabaseTransaction, subject: Subject) {
  if (subject.provider_reference.startsWith(mappedReferencePrefix)) {
    return subject.provider_reference;
  }

  for (let occurrence = 0; ; occurrence++) {
    const reference = contentReference(subject.date, subject.amount_minor, subject.counterparty, subject.description, occurrence);

    if (!await isReferenceTaken(tx, subject.account_id, reference)) {
      return reference;
    }
  }
}

async function isReferenceTaken(tx: DatabaseTransaction, accountId: string, reference: string) {
  const booked = await tx.select({
    id: transactions.id
  }).from(storedTransactions).where(and(eq(transactions.account_id, accountId), eq(transactions.provider_reference, reference))).get();

  return booked !== undefined;
}

/**
 * Marks an imported booking as deleted inside the caller's write transaction. The row stays stored, so later imports recognize and skip it.
 * A counterpart Ufer created for it is removed; any other linked booking stays as a transfer without a counterpart.
 */
export async function markDeleted(tx: DatabaseTransaction, subject: Subject, at: string) {
  if (subject.transfer_id) {
    await dissolveLink(tx, subject);
  }

  await tx.update(transactions).set({
    provider_reference: await rowReference(tx, subject),
    deleted_at: at,
    // A row the import saved excluded keeps that time, which tells it apart when the import's opening balance is checked.
    suppressed_at: sql`COALESCE(${transactions.suppressed_at},${at})`
  }).where(eq(transactions.id, subject.id));
}
