import { HttpError } from "@/lib/errors";
import { syncLease, withLease } from "@/server/jobs/lease";
import type { DatabaseTransaction } from "@/server/database/connection";
import { prepareRules, type Rule } from "@/features/categorization/server/rule-assignment";
import { concerningRule, decideAdoptedTypes, decideRuleCategoryChanges, decideRuleTypeChanges, decidedBy, decidedByStoredRule, type SelectRuleAssignments } from "@/features/categorization/server/rule-decisions";
import { RuleLimitReached, appendedPriority, readRules, removeRule, storeRule, storeRuleDetails, storeRuleEnabled, storeRuleOrder, type NewRule, type RuleDetails } from "@/features/categorization/server/rule-repository";
import { inactiveConditionError, inactiveTargetError, parseRuleCreation, parseRuleEnabled, parseRuleOrder, parseRulePreview, parseRuleUpdate, ruleLimitError } from "@/features/categorization/server/categorization-service";
import { adoptManualAssignments, adoptSourceTransaction, categorizeByRule, clearRuleReferences, findManualAssignments, findPreviewedTransactions, findRuleTypeableTransactions, findUncorrectedTransactions, readManualCandidates, readSourceCandidates, readTypeableBookings, readUncategorizedCandidates, storeRuleAssignments, storeRuleTypes, withRuleReader, withRuleTransaction, type PreviewedTransaction } from "./rule-booking-repository";
import { readActiveAccountIds } from "./booking-accounts";

/** Manual assignments a rule takes over: the selector picks those the rule decides; the excluded transaction is handled separately. */
export type ManualAdoption = {
  select: SelectRuleAssignments;
  excludedTransactionId?: string;
};

/** What a new rule assigns in its creation transaction: matching uncategorized transactions, the manually categorized transaction it was created from, and other manual assignments a person chose to hand to it. */
export type RuleCreationAssignments = {
  uncategorized?: SelectRuleAssignments;
  source?: {
    transactionId: string;
    select: SelectRuleAssignments;
  };
  manual?: ManualAdoption;
};

type AssigningRule = Pick<Rule, "id" | "category_id" | "transaction_type" | "transfer_account_id">;

/** Returns the selected manual assignments to automatic categorization with the rule's category; resolves to the selected IDs. */
async function adoptManual(tx: DatabaseTransaction, rule: AssigningRule, rules: Rule[], adoption: ManualAdoption) {
  const candidates = await readManualCandidates(tx);
  const ids = adoption.select(rules, candidates.filter(candidate => candidate.id !== adoption.excludedTransactionId));

  await adoptManualAssignments(tx, rule, ids);

  return ids;
}

/** Hands the transaction a rule was created from to that rule when the selector confirms the rule decides its manual category; resolves to the adopted IDs. */
async function adoptSource(tx: DatabaseTransaction, rule: AssigningRule, rules: Rule[], source: NonNullable<RuleCreationAssignments["source"]>) {
  const adopted = source.select(rules, await readSourceCandidates(tx, source.transactionId, rule.category_id));

  if (adopted.length > 0) {
    await adoptSourceTransaction(tx, rule, source.transactionId);
  }

  return adopted;
}

/** Sets the rule's type on the bookings it was just given, unless a person or a link decided their type or their account is archived, then pairs transfers so they link to, or create, their counterparts. */
async function applyRuleType(tx: DatabaseTransaction, rule: AssigningRule, ids: string[]) {
  if (ids.length === 0) {
    return;
  }

  const activeAccountIds = await readActiveAccountIds(tx);

  await storeRuleTypes(tx, decideAdoptedTypes(rule, await readTypeableBookings(tx, ids, activeAccountIds)), activeAccountIds);
}

async function assignNewRule(tx: DatabaseTransaction, rule: NewRule, assignments: RuleCreationAssignments) {
  const {
    uncategorized,
    source,
    manual
  } = assignments;

  if (!uncategorized && !source && !manual) {
    return 0;
  }

  const rules = await readRules(tx);
  const adopted = [...(source ? await adoptSource(tx, rule, rules, source) : []), ...(manual ? await adoptManual(tx, rule, rules, manual) : [])];

  if (!uncategorized) {
    await applyRuleType(tx, rule, adopted);

    return 0;
  }

  const ids = uncategorized(rules, await readUncategorizedCandidates(tx));
  const categorized = await categorizeByRule(tx, rule, ids);

  await applyRuleType(tx, rule, [...adopted, ...ids]);

  return categorized;
}

/** Stores the rule and its optional assignments in one write transaction; resolves to the number of categorized uncategorized bookings. */
export async function insertRule(rule: NewRule, assignments: RuleCreationAssignments = {}) {
  return withRuleTransaction(async tx => {
    await storeRule(tx, rule);

    return assignNewRule(tx, rule, assignments);
  });
}

/** Stores a rule after every stored rule, with its optional assignments, in one write transaction. */
export async function appendRule(rule: Omit<NewRule, "priority">, assignments: RuleCreationAssignments = {}) {
  return withRuleTransaction(async tx => {
    const placed = {
      ...rule,
      priority: await appendedPriority(tx)
    };

    await storeRule(tx, placed);

    return assignNewRule(tx, placed, assignments);
  });
}

/**
 * Re-applies an edited, enabled rule to the bookings it decides now or decided before: their category, type and counter account follow the rules, as applying the rules
 * does. Manual corrections and existing transfer links stay unchanged; a booking that becomes a transfer links to, or creates, its counterpart.
 */
/** The bookings whose type saving an edit re-decides: those the rule sets or set the type of, and those whose category it decided, which may fall through to a rule that sets one. */
function editedRuleTypeable<Entry extends Parameters<typeof decideRuleTypeChanges>[0][number]>(entries: Entry[], rules: ReturnType<typeof prepareRules>, id: string, categorizedIds: ReadonlySet<string>) {
  const concerned = new Set(concerningRule(entries, rules, id, entry => entry.type_rule_id).map(entry => entry.id));

  return entries.filter(entry => concerned.has(entry.id) || categorizedIds.has(entry.id));
}

async function applyEditedRule(tx: DatabaseTransaction, id: string) {
  const stored = await readRules(tx);

  if (!stored.some(rule => rule.id === id && rule.enabled)) {
    return;
  }

  const rules = prepareRules(stored);

  const categorized = concerningRule(await findUncorrectedTransactions(tx), rules, id, entry => entry.category_rule_id);

  await storeRuleAssignments(tx, decideRuleCategoryChanges(categorized, rules));

  const activeAccountIds = await readActiveAccountIds(tx);
  const typeable = editedRuleTypeable(await findRuleTypeableTransactions(tx, activeAccountIds), rules, id, new Set(categorized.map(entry => entry.id)));

  await storeRuleTypes(tx, decideRuleTypeChanges(typeable, rules), activeAccountIds);
}

/** Updates the rule's details and re-applies it to the bookings it decides; chosen manual assignments the updated rule decides are returned to it in the same write transaction. */
export async function updateRule(id: string, details: RuleDetails, manual?: ManualAdoption) {
  return withRuleTransaction(async tx => {
    const result = await storeRuleDetails(tx, id, details, new Set(await readActiveAccountIds(tx)));

    // Adopted manual assignments take the rule's category before applying the rule pairs transfers, so a created counterpart copies that category.
    if (result === "saved" && manual) {
      const rule = {
        id,
        category_id: details.category_id,
        transaction_type: details.transaction_type,
        transfer_account_id: details.transfer_account_id
      };

      await applyRuleType(tx, rule, await adoptManual(tx, rule, await readRules(tx), manual));
    }

    if (result === "saved") {
      await applyEditedRule(tx, id);
    }

    return result;
  });
}

export async function createRule(payload: unknown) {
  const {
    rule,
    priority,
    applyToUncategorized,
    sourceTransactionId,
    adoptManual: adopt
  } = await parseRuleCreation(payload, new Set(await withRuleReader(readActiveAccountIds)));
  const select = decidedByStoredRule(rule.id);
  const assignments: RuleCreationAssignments = {
    uncategorized: applyToUncategorized ? select : undefined,
    source: sourceTransactionId === undefined ? undefined : {
      transactionId: sourceTransactionId,
      select
    },
    manual: adopt ? {
      select,
      excludedTransactionId: sourceTransactionId
    } : undefined
  };

  try {
    const categorized = priority === undefined ? await appendRule(rule, assignments) : await insertRule({
      ...rule,
      priority
    }, assignments);

    return {
      ok: true,
      categorized
    };
  } catch (error) {
    if (error instanceof RuleLimitReached) {
      throw await ruleLimitError(error);
    }

    throw error;
  }
}

/** Rule-decided bookings follow the edited rule; manual assignments only change when a person chose to hand them to the rule. */
export async function updateRuleDetails(id: string, payload: unknown) {
  const {
    details,
    adoptManual: adopt
  } = await parseRuleUpdate(payload);
  // Saving applies the rule to bookings, which a running sync would overwrite with the rules it read before.
  const result = await withLease(syncLease, "A sync is running. Save the rule after it has finished.", () => updateRule(id, details, adopt ? {
    select: decidedByStoredRule(id)
  } : undefined));

  if (result === "not_found") {
    throw new HttpError(404, "Rule not found.");
  }

  if (result === "inactive_target") {
    throw inactiveTargetError();
  }

  if (result === "inactive_condition") {
    throw inactiveConditionError();
  }

  return {
    ok: true
  };
}

export async function updateRuleEnabled(id: string, payload: unknown) {
  const enabled = parseRuleEnabled(payload);

  if (!(await withRuleTransaction(tx => storeRuleEnabled(tx, id, enabled)))) {
    throw new HttpError(404, "Rule not found.");
  }

  return {
    ok: true
  };
}

/** Deleting a rule keeps the categories and types it already assigned, without a reference to the deleted rule; only future applications of the rules change. */
export async function deleteRule(id: string) {
  const deleted = await withRuleTransaction(async tx => {
    const removed = await removeRule(tx, id);

    await clearRuleReferences(tx, id);

    return removed;
  });

  if (!deleted) {
    throw new HttpError(404, "Rule not found.");
  }

  return {
    ok: true
  };
}

/** Stores a new matching order. Existing assignments stay unchanged until rules are applied. */
export async function reorderRules(payload: unknown) {
  const {
    ids,
    priorities
  } = parseRuleOrder(payload);

  if (!(await withRuleTransaction(tx => storeRuleOrder(tx, ids, priorities)))) {
    throw new HttpError(409, "The rules have changed. Reload them and try again.");
  }

  return {
    ok: true
  };
}

// The preview lists the newest decided bookings; the counts cover all of them.
const previewListLimit = 50;

type Dated = {
  id: string;
  date: string;
};

function byNewest(first: Dated, second: Dated) {
  return second.date.localeCompare(first.date) || first.id.localeCompare(second.id);
}

function previewedTransaction(transaction: PreviewedTransaction, retyped: ReadonlySet<string>, released: ReadonlySet<string>) {
  return {
    id: transaction.id,
    date: transaction.date,
    amount_minor: transaction.amount_minor,
    currency: transaction.currency,
    payee: transaction.payee,
    description: transaction.description,
    category_id: transaction.category_id,
    manual: transaction.category_source === "manual",
    type_changes: retyped.has(transaction.id),
    released: released.has(transaction.id)
  };
}

/** The bookings whose type or counter account saving the edited rule would change, as saving applies it. */
async function findEditTypeChanges(reader: Parameters<typeof findRuleTypeableTransactions>[0], draft: Rule, storedRules: Rule[], categorizedIds: ReadonlySet<string>) {
  const rules = prepareRules([...storedRules.filter(rule => rule.id !== draft.id), draft]);
  const typeable = editedRuleTypeable(await findRuleTypeableTransactions(reader, await readActiveAccountIds(reader)), rules, draft.id, categorizedIds);

  const accounts = new Map(typeable.map(entry => [entry.id, entry.type_transfer_account_id]));
  // A change of only the recorded rule is not one a person would see.
  const visible = decideRuleTypeChanges(typeable, rules).filter(change => change.changed || change.type_transfer_account_id !== accounts.get(change.id));

  return new Set(visible.map(change => change.id));
}

/** Bookings the edited rule decided before but no longer decides, whose category or type saving the edit changes, as saving applies it. */
function releasedByEdit(draft: Rule, storedRules: Rule[], uncorrected: Awaited<ReturnType<typeof findUncorrectedTransactions>>, decided: Pick<Rule, "id">[], retyped: ReadonlySet<string>) {
  const rules = prepareRules([...storedRules.filter(rule => rule.id !== draft.id), draft]);
  const decidedIds = new Set(decided.map(entry => entry.id));
  const formerly = concerningRule(uncorrected, rules, draft.id, entry => entry.category_rule_id).filter(entry => !decidedIds.has(entry.id));
  const recategorized = decideRuleCategoryChanges(formerly, rules).filter(change => change.recategorized).map(change => change.id);

  return new Set([...recategorized, ...[...retyped].filter(id => !decidedIds.has(id))]);
}

/**
 * Counts the transactions a new rule, or an edited rule in its stored enabled state, would categorize, without storing it. A disabled rule decides nothing. Manual
 * assignments are counted separately: they only follow the rule when a person chooses to return them to automatic categorization.
 */
export async function previewRule(payload: unknown) {
  const {
    draft,
    storedRules,
    categoryId,
    sourceTransactionId,
    editing
  } = await parseRulePreview(payload);
  const enabled = draft.enabled;
  const uncorrected = enabled ? await withRuleReader(findUncorrectedTransactions) : [];
  const decided = decidedBy(draft, storedRules, uncorrected);
  const manualAssignments = enabled ? (await withRuleReader(findManualAssignments)).filter(entry => entry.id !== sourceTransactionId) : [];
  const decidedManual = decidedBy(draft, storedRules, manualAssignments);
  const retyped = enabled && editing ? await withRuleReader(reader => findEditTypeChanges(reader, draft, storedRules, new Set(concerningRule(uncorrected, prepareRules([...storedRules.filter(rule => rule.id !== draft.id), draft]), draft.id, entry => entry.category_rule_id).map(entry => entry.id)))) : new Set<string>();
  // A manually categorized booking the draft still matches is not released, though saving may set its automatic type.
  const released = editing ? releasedByEdit(draft, storedRules, uncorrected, [...decided, ...decidedManual], retyped) : new Set<string>();
  const releasedEntries = [...uncorrected, ...manualAssignments].filter(entry => released.has(entry.id));
  const manualRetyped = decidedManual.filter(entry => retyped.has(entry.id));
  const changing = decided.filter(entry => entry.category_id !== categoryId || retyped.has(entry.id)).length + manualRetyped.length + released.size;
  const listed = [...decided, ...decidedManual, ...releasedEntries].sort(byNewest).slice(0, previewListLimit);
  const transactions = await findPreviewedTransactions(listed.map(entry => entry.id));

  return {
    id: draft.id,
    enabled: Boolean(enabled),
    matched: decided.length,
    uncategorized: decided.filter(entry => entry.category_id === null).length,
    matched_same_category: decided.filter(entry => categoryId !== undefined && entry.category_id === categoryId).length,
    manual: decidedManual.length,
    manual_same_category: decidedManual.filter(entry => categoryId !== undefined && entry.category_id === categoryId).length,
    released: released.size,
    manual_retyped_differing: manualRetyped.filter(entry => entry.category_id !== categoryId).length,
    changing,
    transactions: transactions.map(transaction => previewedTransaction(transaction, retyped, released))
  };
}

/**
 * Re-applies the rules to rule-categorized bookings, then sets the types rules decide and pairs rule-set transfers. Recording which rule decides an unchanged category is
 * not reported as an update.
 */
export async function applyRulesToUncorrectedTransactions() {
  return withRuleTransaction(async tx => {
    const rules = prepareRules(await readRules(tx));
    const categoryChanges = decideRuleCategoryChanges(await findUncorrectedTransactions(tx), rules);

    await storeRuleAssignments(tx, categoryChanges);

    const activeAccountIds = await readActiveAccountIds(tx);
    const typeChanges = decideRuleTypeChanges(await findRuleTypeableTransactions(tx, activeAccountIds), rules);

    await storeRuleTypes(tx, typeChanges, activeAccountIds);

    return {
      updated: categoryChanges.filter(change => change.recategorized).length,
      retyped: typeChanges.filter(change => change.changed).length
    };
  });
}
