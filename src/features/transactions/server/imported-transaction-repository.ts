import { and, eq, sql } from "drizzle-orm";
import type { DatabaseTransaction } from "@/server/database/connection";
import { transactions } from "@/server/database/schema";
import { fileReferencePrefix, mappedReferencePrefix } from "@/lib/booking-references";
import { contentReference } from "@/lib/import-reference";
import { refusable } from "./manual-transaction-repository";
import { dissolveLink } from "./transfer-link-repository";
import { createdCounterpart } from "./transfer-rules";
import { findCounterpart, findSubject, touchesArchivedAccount, type Subject } from "./transfer-subjects";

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
  }).from(transactions).where(and(eq(transactions.account_id, accountId), eq(transactions.provider_reference, reference))).get();

  return booked !== undefined;
}

/** Whether deleting removes only file bookings on manual accounts: a bank would deliver its own again, and a bank-linked account's opening balance follows the bookings stored there, also a counterpart Ufer created before the account was connected. */
async function isDeletable(tx: DatabaseTransaction, subject: Subject) {
  if (subject.account_provider !== "manual" || !subject.provider_reference.startsWith(fileReferencePrefix)) {
    return false;
  }

  const counterpart = await findCounterpart(tx, subject);

  return !counterpart || counterpart.account_provider === "manual" || !createdCounterpart(counterpart);
}

/**
 * Deletes a booking a file import saved on a manual account. The row stays stored as deleted, so later imports recognize and skip it. Any other imported booking can only be excluded.
 * A counterpart Ufer created for it goes with it; any other linked booking stays as a transfer without a counterpart. The cash side of a trade belongs to the trade.
 */
export async function deleteImportedTransaction(id: string, at: string) {
  return refusable(async tx => {
    const subject = await findSubject(tx, id);

    if (!subject) {
      return "not_found";
    }

    if (await touchesArchivedAccount(tx, subject)) {
      return "archived_account";
    }

    if (!await isDeletable(tx, subject)) {
      return "not_deletable";
    }

    if (subject.trade_leg) {
      return "trade_leg";
    }

    if (subject.transfer_id) {
      await dissolveLink(tx, subject);
    }

    await tx.update(transactions).set({
      provider_reference: await rowReference(tx, subject),
      deleted_at: at,
      // A row the import saved excluded keeps that time, which tells it apart when the import's opening balance is checked.
      suppressed_at: sql`COALESCE(${transactions.suppressed_at},${at})`
    }).where(eq(transactions.id, id));

    return "saved";
  });
}
