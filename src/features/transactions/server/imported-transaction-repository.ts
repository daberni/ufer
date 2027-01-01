import { and, eq } from "drizzle-orm";
import type { DatabaseTransaction } from "@/server/database/connection";
import { deletedImportRows, transactions } from "@/server/database/schema";
import { fileReferencePrefix, mappedReferencePrefix } from "@/lib/booking-references";
import { contentReference } from "@/lib/import-reference";
import { refusable } from "./manual-transaction-repository";
import { returnToBankOpeningBalance } from "./opening-balance-repository";
import { dissolveLink } from "./transfer-link-repository";
import { findSubject, touchesArchivedAccount, type Subject } from "./transfer-subjects";

/**
 * The reference an import derives for the booking's row. The retired fixed-column import's own references never recur, so its bookings are recognized by content.
 * Identical rows differ by their occurrence, so each deleted twin takes the first one no other booking or deleted row has.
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
  const deleted = await tx.select({
    reference: deletedImportRows.reference
  }).from(deletedImportRows).where(and(eq(deletedImportRows.account_id, accountId), eq(deletedImportRows.reference, reference))).get();
  const booked = await tx.select({
    id: transactions.id
  }).from(transactions).where(and(eq(transactions.account_id, accountId), eq(transactions.provider_reference, reference))).get();

  return Boolean(deleted ?? booked);
}

/**
 * Deletes a booking imported from a file with its split and remembers its row, so later imports skip it. A bank would deliver its booking again, so a synced one can only be excluded.
 * A counterpart Ufer created for it goes with it; any other linked booking stays as a transfer without a counterpart. The cash side of a trade belongs to the trade.
 */
export async function deleteImportedTransaction(id: string) {
  return refusable(async tx => {
    const subject = await findSubject(tx, id);

    if (!subject) {
      return "not_found";
    }

    if (await touchesArchivedAccount(tx, subject)) {
      return "archived_account";
    }

    if (!subject.provider_reference.startsWith(fileReferencePrefix)) {
      return "not_deletable";
    }

    if (subject.trade_leg) {
      return "trade_leg";
    }

    if (subject.transfer_id) {
      await dissolveLink(tx, subject);
    }

    await tx.insert(deletedImportRows).values({
      account_id: subject.account_id,
      reference: await rowReference(tx, subject)
    }).onConflictDoNothing();
    await returnToBankOpeningBalance(tx, subject.account_id, eq(transactions.id, id));
    await tx.delete(transactions).where(eq(transactions.id, id));

    return "saved";
  });
}
