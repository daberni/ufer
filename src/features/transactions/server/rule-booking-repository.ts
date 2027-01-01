import { and, eq, inArray, isNotNull, isNull, asc, sql } from "drizzle-orm";
import { database, type DatabaseTransaction } from "@/server/database/connection";
import type { Transaction } from "@/server/database/models";
import { transactions } from "@/server/database/schema";
import { readActiveAccountIds } from "./booking-accounts";
import { pairTransfers } from "./transfer-pairing-repository";
import { notSplit } from "./split-repository";
import { ruleTypeable } from "./rule-typeability";
import { createdCounterpartPrefix } from "@/lib/booking-references";
import { derivedTransactionType } from "@/lib/transaction-types";

// Bounds the bound parameters of each update for both local SQLite and remote libSQL deployments.
const assignmentChunkSize = 500;

/** Reads with the application connection, or inside a write transaction. */
type Reader = Pick<DatabaseTransaction, "select">;

const ruleText = {
  id: transactions.id,
  account_id: transactions.account_id,
  counterparty: transactions.counterparty,
  description: transactions.description,
  counterparty_override: transactions.counterparty_override,
  description_override: transactions.description_override
};

function chunks(ids: string[]) {
  const result: string[][] = [];

  for (let offset = 0; offset < ids.length; offset += assignmentChunkSize) {
    result.push(ids.slice(offset, offset + assignmentChunkSize));
  }

  return result;
}

/** Runs a rule use case in one write transaction; rule and booking writes take the provided transaction. */
export async function withRuleTransaction<Result>(work: (tx: DatabaseTransaction) => Promise<Result>) {
  const db = await database();

  return db.transaction(work);
}

/** Runs reads with the application connection outside a write transaction. */
export async function withRuleReader<Result>(work: (reader: Reader) => Promise<Result>) {
  return work(await database());
}

// Archiving freezes bookkeeping but not categorization, so rules categorize bookings on archived accounts without changing their type: type reads and writes take the active accounts the use case read in the same transaction.
function onActiveAccount(activeAccountIds: string[]) {
  return inArray(transactions.account_id, activeAccountIds);
}

const manualScope = and(eq(transactions.category_source, "manual"), notSplit);

/** Manually categorized, unsplit bookings with the text rules match. */
export function readManualCandidates(tx: DatabaseTransaction) {
  return tx.select(ruleText).from(transactions).where(manualScope);
}

/** Returns the given manual assignments to automatic categorization with the rule's category and a reference to the rule. */
export async function adoptManualAssignments(tx: DatabaseTransaction, rule: {
  id: string;
  category_id: string
}, ids: string[]) {
  for (const chunk of chunks(ids)) {
    await tx.update(transactions).set({
      category_id: rule.category_id,
      category_source: "rule",
      category_rule_id: rule.id
    }).where(and(inArray(transactions.id, chunk), eq(transactions.category_source, "manual")));
  }
}

function sourceScope(transactionId: string, categoryId: string) {
  return and(eq(transactions.id, transactionId), eq(transactions.category_source, "manual"), eq(transactions.category_id, categoryId));
}

/** The transaction a rule is created from, while it is still manually categorized with the rule's category. */
export function readSourceCandidates(tx: DatabaseTransaction, transactionId: string, categoryId: string) {
  return tx.select(ruleText).from(transactions).where(sourceScope(transactionId, categoryId));
}

/** Hands the transaction a rule was created from to that rule; it keeps its category. */
export async function adoptSourceTransaction(tx: DatabaseTransaction, rule: {
  id: string;
  category_id: string
}, transactionId: string) {
  await tx.update(transactions).set({
    category_source: "rule",
    category_rule_id: rule.id
  }).where(sourceScope(transactionId, rule.category_id));
}

/** Uncategorized bookings rules may categorize. */
export function readUncategorizedCandidates(tx: DatabaseTransaction) {
  return tx.select(ruleText).from(transactions).where(and(eq(transactions.category_source, "rule"), isNull(transactions.category_id)));
}

/** Gives the bookings the rule's category; resolves to the number of categorized bookings. */
export async function categorizeByRule(tx: DatabaseTransaction, rule: {
  id: string;
  category_id: string
}, ids: string[]) {
  let categorized = 0;

  for (const chunk of chunks(ids)) {
    const result = await tx.update(transactions).set({
      category_id: rule.category_id,
      category_rule_id: rule.id
    }).where(inArray(transactions.id, chunk));

    categorized += result.rowsAffected;
  }

  return categorized;
}

/** The given bookings whose type a rule may set, on active accounts. */
export async function readTypeableBookings(tx: DatabaseTransaction, ids: string[], activeAccountIds: string[]) {
  const found = [];

  for (const chunk of chunks(ids)) {
    found.push(...await tx.select({
      id: transactions.id,
      account_id: transactions.account_id,
      amount_minor: transactions.amount_minor,
      type_rule_id: transactions.type_rule_id,
      transfer_detected: transactions.transfer_detected
    }).from(transactions).where(and(inArray(transactions.id, chunk), ruleTypeable, onActiveAccount(activeAccountIds))));
  }

  return found;
}

type RuleType = Pick<Transaction, "id" | "type" | "type_rule_id" | "type_transfer_account_id">;

/** Stores rule-decided types on bookings nobody corrected or linked and whose account is active, then pairs transfers so rule-set transfers link to, or create, their counterparts. */
export async function storeRuleTypes(tx: DatabaseTransaction, entries: RuleType[], activeAccountIds: string[]) {
  for (const entry of entries) {
    await tx.update(transactions).set({
      type: entry.type,
      type_rule_id: entry.type_rule_id,
      type_transfer_account_id: entry.type_transfer_account_id
    }).where(and(eq(transactions.id, entry.id), ruleTypeable, onActiveAccount(activeAccountIds)));
  }

  await pairTransfers(tx);
}

/** Stores rule-decided types in their own write transaction; an account archived after the candidates were read keeps its types. */
export async function saveRuleTypes(entries: RuleType[]) {
  const db = await database();

  await db.transaction(async tx => storeRuleTypes(tx, entries, await readActiveAccountIds(tx)));
}

/** Removes a deleted rule's references; the bookings keep their category and type. */
export async function clearRuleReferences(tx: DatabaseTransaction, ruleId: string) {
  await tx.update(transactions).set({
    category_rule_id: null
  }).where(eq(transactions.category_rule_id, ruleId));
  await tx.update(transactions).set({
    type_rule_id: null
  }).where(eq(transactions.type_rule_id, ruleId));
}

/** Manually categorized transactions with the text rules match. */
export async function findManualAssignments(reader: Reader) {
  return reader.select({
    ...ruleText,
    date: transactions.date,
    category_id: transactions.category_id
  }).from(transactions).where(manualScope);
}

/** Rule-categorized bookings, archived accounts included, since archiving does not freeze categories. */
export async function findUncorrectedTransactions(reader: Reader) {
  return reader.select({
    ...ruleText,
    date: transactions.date,
    category_id: transactions.category_id,
    category_rule_id: transactions.category_rule_id
  }).from(transactions).where(eq(transactions.category_source, "rule"));
}

/** The bookings a rule preview lists, with the payee a person sees. */
export async function findPreviewedTransactions(ids: string[]) {
  if (ids.length === 0) {
    return [];
  }

  const db = await database();

  return db.select({
    id: transactions.id,
    date: transactions.date,
    amount_minor: transactions.amount_minor,
    currency: transactions.currency,
    payee: sql<string>`coalesce(${transactions.counterparty_override}, ${transactions.counterparty})`,
    description: sql<string>`coalesce(${transactions.description_override}, ${transactions.description})`,
    category_id: transactions.category_id,
    category_source: transactions.category_source
  }).from(transactions).where(inArray(transactions.id, ids)).orderBy(sql`${transactions.date} desc`, asc(transactions.id));
}

export type PreviewedTransaction = Awaited<ReturnType<typeof findPreviewedTransactions>>[number];

/** Stores re-applied categories on bookings that are still rule-categorized. */
export async function storeRuleAssignments(tx: DatabaseTransaction, entries: Pick<Transaction, "id" | "category_id" | "category_rule_id">[]) {
  for (const entry of entries) {
    await tx.update(transactions).set({
      category_id: entry.category_id,
      category_rule_id: entry.category_rule_id
    }).where(and(eq(transactions.id, entry.id), eq(transactions.category_source, "rule")));
  }
}

/** Bookings whose type rules may set, with the text rules match and the rule that set their current type. */
export async function findRuleTypeableTransactions(tx: DatabaseTransaction, activeAccountIds: string[]) {
  return tx.select({
    ...ruleText,
    amount_minor: transactions.amount_minor,
    type: transactions.type,
    type_rule_id: transactions.type_rule_id,
    type_transfer_account_id: transactions.type_transfer_account_id,
    transfer_detected: transactions.transfer_detected
  }).from(transactions).where(and(onActiveAccount(activeAccountIds), ruleTypeable));
}

// Releasing a link may delete or retype its counterpart, so a link whose counterpart sits on an archived account stays frozen with it.
const counterpartOnArchivedAccount = sql`EXISTS (SELECT 1 FROM transactions other JOIN accounts other_account ON other_account.id=other.account_id WHERE other.transfer_id=${transactions.transfer_id} AND other.id<>${transactions.id} AND other_account.archived_at IS NOT NULL)`;

/** Transfers a rule typed and pairing linked automatically, on active accounts with active counterparts; a person's type or link excludes them. */
export async function findRuleLinkedTransfers(tx: DatabaseTransaction, activeAccountIds: string[]) {
  const rows = await tx.select({
    ...ruleText,
    amount_minor: transactions.amount_minor,
    type: transactions.type,
    type_rule_id: transactions.type_rule_id,
    type_transfer_account_id: transactions.type_transfer_account_id,
    transfer_detected: transactions.transfer_detected
  }).from(transactions).where(and(onActiveAccount(activeAccountIds), eq(transactions.type_source, "auto"), eq(transactions.transfer_source, "auto"), isNotNull(transactions.transfer_id), isNotNull(transactions.type_rule_id), notSplit, sql`NOT ${counterpartOnArchivedAccount}`));

  return rows.map(row => ({
    ...row,
    type_rule_id: String(row.type_rule_id)
  }));
}

/**
 * Ends the automatic links of the given rule-linked transfers. The counterpart Ufer created for a booking is removed; another counterpart stays as its own booking and, unless
 * a person set its type, returns to the type its amount implies, so the rules and pairing decide it again.
 */
export async function releaseRuleTransfers(tx: DatabaseTransaction, ids: string[]) {
  for (const id of ids) {
    const subject = await tx.select({
      transfer_id: transactions.transfer_id
    }).from(transactions).where(eq(transactions.id, id)).get();

    if (!subject?.transfer_id) {
      continue;
    }

    const counterparts = await tx.select({
      id: transactions.id,
      provider_reference: transactions.provider_reference,
      amount_minor: transactions.amount_minor,
      type_source: transactions.type_source,
      type_rule_id: transactions.type_rule_id,
      transfer_detected: transactions.transfer_detected
    }).from(transactions).where(and(eq(transactions.transfer_id, subject.transfer_id), sql`${transactions.id}<>${id}`));

    await tx.update(transactions).set({
      transfer_id: null
    }).where(eq(transactions.id, id));

    for (const counterpart of counterparts) {
      if (counterpart.provider_reference === `${createdCounterpartPrefix}${id}`) {
        await tx.delete(transactions).where(eq(transactions.id, counterpart.id));

        continue;
      }

      const released = counterpart.type_source === "auto" && counterpart.type_rule_id === null ? {
        type: derivedTransactionType(counterpart.amount_minor, counterpart.transfer_detected === 1)
      } : {};

      await tx.update(transactions).set({
        ...released,
        transfer_id: null
      }).where(eq(transactions.id, counterpart.id));
    }
  }
}
