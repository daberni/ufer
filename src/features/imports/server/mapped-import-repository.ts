import { keepBankOpeningBalanceFirst } from "@/features/transactions/server/opening-balance-repository";
import { bookableAccount } from "@/features/transactions/server/booking-accounts";
import { alignEnteredLeg } from "@/features/transactions/server/transfer-link-repository";
import { enteredInUfer } from "@/features/transactions/server/transfer-rules";
import { findCounterpart, findSubject } from "@/features/transactions/server/transfer-subjects";
import type { ImportType } from "../import-rows";
import { randomUUID } from "node:crypto";
import { and, between, eq, inArray, ne, notInArray, or, sql } from "drizzle-orm";
import { database, type DatabaseTransaction } from "@/server/database/connection";
import { accounts, categories, transactionSplits, transactions } from "@/server/database/schema";
import type { AccountKind } from "@/features/accounts/account-kinds";
import { manualEntryPrefix } from "@/lib/booking-references";
import { newCategoryColor } from "@/features/categorization/category-color-suggestions";
import { suggestCategoryIcon, type CategoryIconKey } from "@/features/categorization/category-icons";
import { createCategory } from "@/features/categorization/server/category-repository";
import { derivedTransactionType, type RuleTransactionType } from "@/lib/transaction-types";
import type { SplitPartValues } from "@/features/transactions/server/split-repository";
import { matchingWindow } from "@/lib/booking-matching";
import type { StoredBooking } from "./row-decisions";

const referenceChunkSize = 500;

const isTransfer = sql<boolean>`(${transactions.type} = 'transfer' OR ${transactions.transfer_id} IS NOT NULL)`.mapWith(value => Boolean(value));

/** A type a person or rule set, a linked transfer's, a balance booking's or a split booking's, which stays income or expense: an update from the file leaves it. */
const typeLocked = sql<boolean>`(${transactions.type_source} = 'manual' OR ${transactions.type_rule_id} IS NOT NULL OR ${transactions.transfer_id} IS NOT NULL OR ${transactions.type} IN ('opening_balance','adjustment') OR EXISTS (SELECT 1 FROM ${transactionSplits} WHERE "transaction_splits"."transaction_id" = "transactions"."id"))`.mapWith(value => Boolean(value));

/** The columns duplicate matching and the review compare. */
const storedBooking = {
  id: transactions.id,
  reference: transactions.provider_reference,
  date: transactions.date,
  bookingDate: transactions.booking_date,
  amount: transactions.amount_minor,
  counterparty: transactions.counterparty,
  description: transactions.description,
  transfer: isTransfer,
  type: transactions.type,
  typeLocked,
  payeeOverride: transactions.counterparty_override,
  descriptionOverride: transactions.description_override
};

export type MappedEntry = {
  reference: string;
  date: string;
  amount: number;
  currency: string;
  counterparty: string;
  description: string;
  categoryId: string | null;
  categorySource: "rule" | "manual";
  /** The rule that decided a rule-sourced category. */
  categoryRuleId: string | null;
  /** The type the deciding rule sets; null leaves the automatic type. */
  ruleType: RuleTransactionType | null;
  typeRuleId: string | null;
  typeTransferAccountId: string | null;
  /** The type the file's type column states; null derives it from the amount. A transfer is saved as detected so pairing can link it, and an expense with a positive amount is a refund. */
  fileType: ImportType | null;
  /** When set, the booking is saved hidden: stored for duplicate matching but excluded from balances, reports and pairing. */
  hiddenAt: string | null;
  /** The parts of a split booking, saved with it; the booking itself then has no category. */
  parts: SplitPartValues[] | null;
};

export type NewImportAccount = {
  name: string;
  kind: AccountKind;
  currency: string;
};

/** A new account's opening balance: `current` is its balance today, so the booking is that amount minus its other transactions; `start` is booked as given. */
export type OpeningBalance = {
  id: string;
  kind: "current" | "start";
  amount: number;
  date: string;
};

/** A category a "create" choice asks for; rows refer to it by `id` until the save creates it. */
export type NewImportCategory = {
  id: string;
  name: string;
  /** The icon and color the person saw; without them the category gets the ones the category dialog would suggest for the name. */
  shown?: {
    color: string;
    icon: CategoryIconKey | null;
  };
};

/**
 * Creates a category for an import within the caller's write transaction, or returns the category that already has an equivalent name.
 * Resolves to the category's ID and whether this call inserted it.
 */
export async function createImportCategory(tx: DatabaseTransaction, category: NewImportCategory) {
  const icon = category.shown ? category.shown.icon : suggestCategoryIcon(category.name);
  const shownColor = category.shown?.color;

  return createCategory(tx, {
    id: category.id,
    name: category.name,
    icon,
    color: shownColor ?? (existing => newCategoryColor(category.name, icon, existing))
  });
}

/** A manual or bank-linked account. */
export async function findImportTarget(id: string) {
  const db = await database();

  return db.select({
    id: accounts.id,
    name: accounts.name,
    kind: accounts.kind,
    currency: accounts.currency,
    provider: accounts.provider,
    archived_at: accounts.archived_at
  }).from(accounts).where(and(eq(accounts.id, id), bookableAccount)).get();
}

/** Rows that decide a new import account's opening balance: all but those the import itself saved hidden, which the shown balance never includes. */
const countedTowardOpening = sql`(${transactions.suppressed_at} IS NULL OR ${transactions.suppressed_at}<>${transactions.created_at})`;

/** The opening balance an import booked on its new account under one of the given IDs, with the sum of the account's other transactions. */
export async function findImportOpening(accountId: string, ids: string[]) {
  const db = await database();
  const opening = await db.select({
    id: transactions.id,
    date: transactions.date,
    amount: transactions.amount_minor
  }).from(transactions).where(and(eq(transactions.account_id, accountId), inArray(transactions.id, ids))).get();

  if (!opening) {
    return null;
  }

  // Rows a person hid later count here too: this sum identifies the import's stated balance, which they did not change. Rows hidden by the import never counted toward it.
  const others = await db.select({
    total: sql<number>`COALESCE(SUM(${transactions.amount_minor}),0)`.mapWith(Number)
  }).from(transactions).where(and(eq(transactions.account_id, accountId), ne(transactions.id, opening.id), countedTowardOpening)).get();

  return {
    ...opening,
    others: others?.total ?? 0
  };
}

/** Bookings that imported rows could duplicate, hidden ones included so a later import does not add them again; balance corrections are never imported rows. */
function bookingsBetween(executor: Executor, accountId: string, from: string, to: string): Promise<StoredBooking[]> {
  // A bank booking may match on its value date or on the bank's booking date.
  const inWindow = or(between(transactions.date, from, to), between(transactions.booking_date, from, to));
  const scope = and(eq(transactions.account_id, accountId), inWindow, notInArray(transactions.type, ["opening_balance", "adjustment"]));

  return executor.select(storedBooking).from(transactions).where(scope);
}

export async function listCategoryNames() {
  const db = await database();

  return db.select({
    id: categories.id,
    name: categories.name
  }).from(categories);
}

type Executor = Pick<DatabaseTransaction, "select">;

/** The account's bookings that rows could duplicate: those near the rows' dates and those with the rows' references, inside `tx` when given. */
export async function findCandidateBookings(accountId: string, entries: MappedEntry[], tx?: DatabaseTransaction) {
  const executor: Executor = tx ?? await database();
  const window = entries.length === 0 ? undefined : matchingWindow(entries.map(entry => entry.date).sort());
  const nearby = window ? await bookingsBetween(executor, accountId, window.from, window.to) : [];
  // A row identified by an export ID may have moved further than the window since it was imported; its reference still identifies it.
  const sameReference = await bookingsWithReferences(executor, accountId, entries.map(entry => entry.reference));
  const nearbyReferences = new Set(nearby.map(booking => booking.reference));

  return [...nearby, ...sameReference.filter(booking => !nearbyReferences.has(booking.reference))];
}

async function bookingsWithReferences(executor: Executor, accountId: string, references: string[]) {
  const found: StoredBooking[] = [];

  for (let offset = 0; offset < references.length; offset += referenceChunkSize) {
    const chunk = references.slice(offset, offset + referenceChunkSize);

    found.push(...await executor.select(storedBooking).from(transactions).where(and(eq(transactions.account_id, accountId), inArray(transactions.provider_reference, chunk))));
  }

  return found;
}

/** Creates a new import account; the ID is stable per import and source account, so a retried or later batch reuses the account. */
export async function insertImportAccount(tx: DatabaseTransaction, accountId: string, account: NewImportAccount) {
  await tx.insert(accounts).values({
    id: accountId,
    name: account.name,
    kind: account.kind,
    currency: account.currency
  }).onConflictDoNothing();
}

/** Inserts new rows with their split parts; a row whose reference the account already has is skipped. Returns the inserted bookings with their dates. */
export async function insertEntries(tx: DatabaseTransaction, accountId: string, fresh: MappedEntry[]) {
  const dates = new Map(fresh.map(entry => [entry.reference, entry.date]));
  const saved: {
    id: string;
    reference: string;
    date: string;
  }[] = [];

  // Bound statement parameters for both local SQLite and remote libSQL deployments.
  for (let offset = 0; offset < fresh.length; offset += 50) {
    const values = fresh.slice(offset, offset + 50).map(entry => ({
      id: randomUUID(),
      account_id: accountId,
      provider_reference: entry.reference,
      date: entry.date,
      amount_minor: entry.amount,
      currency: entry.currency,
      counterparty: entry.counterparty,
      description: entry.description,
      category_id: entry.categoryId,
      category_source: entry.categorySource,
      category_rule_id: entry.categoryRuleId,
      // A rule's type wins over the file's type, as on syncs; a transfer marker restores Transfer when the rule stops deciding.
      type: entry.ruleType ?? entry.fileType ?? derivedTransactionType(entry.amount),
      type_rule_id: entry.typeRuleId,
      type_transfer_account_id: entry.typeTransferAccountId,
      transfer_detected: entry.fileType === "transfer" ? 1 : 0,
      // A row hidden by the import shares its creation time, which tells it apart from a booking a person hid later.
      ...(entry.hiddenAt ? {
        created_at: entry.hiddenAt,
        suppressed_at: entry.hiddenAt
      } : {})
    }));
    const rows = await tx.insert(transactions).values(values).onConflictDoNothing({
      target: [transactions.account_id, transactions.provider_reference]
    }).returning({
      id: transactions.id,
      reference: transactions.provider_reference
    });

    saved.push(...rows.map(row => ({
      ...row,
      date: dates.get(row.reference) ?? ""
    })));
    await saveImportedParts(tx, rows, fresh);
  }

  return saved;
}

/** Older history imported into a bank-linked account was part of its opening balance, which moves before the inserted bookings. */
export async function keepOpeningBeforeImported(tx: DatabaseTransaction, accountId: string, insertedIds: string[]) {
  await keepBankOpeningBalanceFirst(tx, accountId, insertedIds.length ? inArray(transactions.id, insertedIds) : undefined);
}

/** Writes a matched row's payee and description, and its type when the file states one the booking may take, onto the source fields; overrides, category, splits and links are separate and stay. */
export async function updateSourceFields(tx: DatabaseTransaction, accountId: string, reference: string, entry: MappedEntry, withType: boolean) {
  await tx.update(transactions).set({
    counterparty: entry.counterparty,
    description: entry.description,
    ...(withType && entry.fileType ? {
      type: entry.fileType,
      transfer_detected: entry.fileType === "transfer" ? 1 : 0
    } : {})
  }).where(and(eq(transactions.account_id, accountId), eq(transactions.provider_reference, reference)));
}

/**
 * Turns a counterpart Ufer created for a transfer into the real booking a row delivers: it takes the row's reference, date and source text, so unlinking keeps it and importing the file again finds it.
 * Its transfer link, category, type, payee and description overrides and hidden state stay, and its amount already equals the row's, as matching requires. A leg entered in Ufer on the other side now follows the imported booking's date, as with any imported booking it is linked with, unless its account is archived.
 */
export async function replaceCreatedCounterpart(tx: DatabaseTransaction, accountId: string, reference: string, entry: MappedEntry) {
  const [replaced] = await tx.update(transactions).set({
    provider_reference: entry.reference,
    date: entry.date,
    counterparty: entry.counterparty,
    description: entry.description
  }).where(and(eq(transactions.account_id, accountId), eq(transactions.provider_reference, reference))).returning({
    id: transactions.id
  });
  const imported = replaced ? await findSubject(tx, replaced.id) : undefined;
  const entered = imported ? await findCounterpart(tx, imported) : undefined;

  // An archived account's bookings stay frozen, so its entered leg keeps its date.
  if (imported && entered && enteredInUfer(entered) && entered.account_archived_at === null) {
    await alignEnteredLeg(tx, entered, imported);
  }
}

/** Saves the parts of the split bookings just inserted; a booking that already existed keeps whatever split it has, so importing again adds no parts. */
async function saveImportedParts(tx: DatabaseTransaction, inserted: {
  id: string;
  reference: string;
}[], entries: MappedEntry[]) {
  const partsByReference = new Map(entries.flatMap(entry => entry.parts ? [[entry.reference, entry.parts] as const] : []));
  const values = inserted.flatMap(row => (partsByReference.get(row.reference) ?? []).map((part, position) => ({
    id: randomUUID(),
    transaction_id: row.id,
    position,
    amount_minor: part.amount,
    category_id: part.categoryId,
    note: part.note
  })));

  // Bound statement parameters like the bookings themselves.
  for (let offset = 0; offset < values.length; offset += 100) {
    await tx.insert(transactionSplits).values(values.slice(offset, offset + 100));
  }
}

/** The sum of the account's transactions other than its opening balance that decide a new import account's opening balance. */
export async function readOpeningOthers(tx: DatabaseTransaction, accountId: string, openingId: string) {
  const others = await tx.select({
    total: sql<number>`COALESCE(SUM(${transactions.amount_minor}),0)`.mapWith(Number)
  }).from(transactions).where(and(eq(transactions.account_id, accountId), ne(transactions.id, openingId), countedTowardOpening)).get();

  return others?.total ?? 0;
}

/** Books or updates a new import account's opening balance with the given amount, in the account's currency when it exists. */
export async function saveOpeningBalance(tx: DatabaseTransaction, accountId: string, currency: string, opening: OpeningBalance, amount: number) {
  const account = await tx.select({
    currency: accounts.currency
  }).from(accounts).where(eq(accounts.id, accountId)).get();

  await tx.insert(transactions).values({
    id: opening.id,
    account_id: accountId,
    provider_reference: `${manualEntryPrefix}${opening.id}`,
    date: opening.date,
    amount_minor: amount,
    currency: account?.currency ?? currency,
    counterparty: "",
    description: "",
    category_id: null,
    category_source: "manual",
    type: "opening_balance",
    type_source: "manual"
  }).onConflictDoUpdate({
    target: transactions.id,
    set: {
      date: opening.date,
      amount_minor: amount
    }
  });
}
