import { Temporal } from "temporal-polyfill";
import { readTransaction } from "./transaction-list-query";
import { syncLease, withLease } from "@/server/jobs/lease";
import { HttpError, ValidationError } from "@/lib/errors";
import { z } from "zod";
import { minorUnits } from "@/lib/money";
import { assignRules, categorizeEntries, prepareRules, ruleAssignment, type RuleText } from "@/features/categorization/server/rule-assignment";
import { today, validDate } from "@/lib/time";
import { requireWritableManualAccount } from "./booking-accounts";
import { categoryExists } from "@/features/categorization/server/category-repository";
import { listRules } from "@/features/categorization/server/rule-repository";
import { entryTransactionTypes } from "@/lib/transaction-types";
import { createManualTransaction, deleteManualTransaction, findEntryAccount, refusable, updateManualTransaction, type ManualEntryResult } from "./manual-transaction-repository";
import { markDeleted } from "./imported-transaction-repository";
import { deletionRefusal } from "./deletion-decision";
import { returnTransactionToRules, saveTransactionDetails, setTransactionCategory, setTransactionHidden } from "./transaction-repository";
import { isSplit, type SplitChange } from "./split-repository";
import { splitDecision, splitInput } from "./split-service";
import { manualLinkDays } from "./transfer-pairing";
import { findCounterpart, findSubject, readTransferOptions } from "./transfer-subjects";
import type { TransferTarget } from "./type-change-decision";
import { formatCount } from "@/lib/locale";
import { currentFormatLocale } from "@/server/http/request-locale";

// A category ID or null sets the category manually; automatic returns the transaction to the rules.
const categoryChoice = z.union([z.object({
  category_id: z.string().min(1).nullable()
}).strict(), z.object({
  automatic: z.literal(true)
}).strict()]);

/** Sets a transaction's category manually, or returns it to automatic categorization with the category and rule that the stored rules decide. */
export async function updateTransactionCategory(id: string, payload: unknown) {
  const choice = categoryChoice.parse(payload);
  const assignment = "automatic" in choice ? await automaticCategory(id) : await manualCategory(id, choice.category_id);

  // The write skips split bookings, whose categories are their parts; removing the split returns one to the rules.
  if (!assignment && await isSplit(id)) {
    throw new HttpError(409, "This transaction is split. Change its parts or remove the split instead.");
  }

  if (!assignment) {
    throw new HttpError(404, "Transaction not found.");
  }

  return assignment;
}

function automaticCategory(id: string) {
  return returnTransactionToRules(id, assignRules);
}

async function manualCategory(id: string, categoryId: string | null) {
  if (categoryId && !(await categoryExists(categoryId))) {
    throw new ValidationError("Category does not exist.");
  }

  return setTransactionCategory(id, categoryId);
}

// Omitted keeps a transfer's current link; null means no counterpart.
const transferTarget = z.union([z.object({
  counterpart_id: z.string().min(1)
}).strict(), z.object({
  account_id: z.string().min(1)
}).strict()]).nullable();

// remove_split removes a split and split replaces its parts in the same write as the details, so a rejected save keeps the split and the parts always match the saved amount.
const typeInput = z.object({
  type: z.enum(entryTransactionTypes),
  transfer: transferTarget.optional(),
  remove_split: z.literal(true).optional(),
  split: splitInput.optional()
});

async function splitChange(input: z.infer<typeof typeInput>): Promise<SplitChange | undefined> {
  if (input.remove_split && input.split) {
    throw new ValidationError("Either remove the split or save its parts.");
  }

  if (input.remove_split) {
    return {
      remove: assignRules
    };
  }

  if (input.split) {
    return {
      replace: await splitDecision(input.split)
    };
  }

  return undefined;
}

// Omitted text keeps a booking's current payee or description.
const detailsInput = typeInput.extend({
  counterparty: z.string().trim().max(500).optional(),
  description: z.string().trim().max(2000).optional()
});

const typeFailures: Record<Exclude<ManualEntryResult, "saved" | "not_found" | "hidden" | "archived_account" | "not_a_candidate" | "trade_leg">, string> = {
  manual_account_only: "On a bank-linked account, opening balances and adjustments keep their type and other bookings cannot become one.",
  counterpart_not_found: "The selected booking does not exist.",
  account_not_found: "Choose one of your manual accounts.",
  same_account: "A transfer moves money between two different accounts.",
  currency_mismatch: "The manual account must use the booking's currency.",
  zero_amount: "A booking without an amount cannot be a transfer to another account.",
  created_counterpart: "Ufer created this booking for the transfer of its linked booking. Change where the transfer goes on that booking, or remove this one.",
  not_entered: "Only transactions entered in Ufer on a manual account can be edited or deleted this way.",
  not_deletable: "Only transactions entered in Ufer or imported from a file into a manual account can be deleted. Exclude this one instead.",
  follows_import: "This booking is linked with an imported booking and keeps its date and amount. Unlink it to change them.",
  entered: "This transaction was entered in Ufer. Edit or delete it instead.",
  split: "Remove the split before changing this transaction to another type.",
  split_mismatch: "The split no longer adds up to the new amount. Adjust its parts or remove the split."
};

async function requireSaved(result: ManualEntryResult) {
  if (result === "not_found") {
    throw new HttpError(404, "Transaction not found.");
  }

  if (result === "archived_account") {
    throw new HttpError(409, "This account is archived. Restore the account first.");
  }

  if (result === "trade_leg") {
    throw new HttpError(409, "This booking is the cash side of a security trade. Change or delete the trade instead.");
  }

  if (result === "hidden") {
    throw new HttpError(409, "This transaction is hidden. Show it before linking it with another booking.");
  }

  if (result === "not_a_candidate") {
    throw new ValidationError(`Link a booking with the opposite amount in the same currency on another account, at most ${formatCount(manualLinkDays, await currentFormatLocale())} days apart.`);
  }

  if (result !== "saved") {
    throw new ValidationError(typeFailures[result]);
  }
}

function target(transfer: z.infer<typeof transferTarget> | undefined): TransferTarget | undefined {
  if (!transfer) {
    return transfer;
  }

  return "counterpart_id" in transfer ? {
    counterpartId: transfer.counterpart_id
  } : {
    accountId: transfer.account_id
  };
}

/** Saves a transaction's type and, for a transfer, where it goes; an imported booking also takes the person's payee and description, which later syncs and imports keep. */
export async function updateTransactionDetails(id: string, payload: unknown) {
  const input = detailsInput.parse(payload);

  if (input.type !== "transfer" && input.transfer) {
    throw new ValidationError("Only a transfer has a target account.");
  }

  const text = {
    counterparty: input.counterparty,
    description: input.description
  };

  await requireSaved(await saveTransactionDetails(id, input.type, target(input.transfer), text, await splitChange(input)));

  return {
    ok: true
  };
}

const entryInput = typeInput.extend({
  date: z.string().refine(validDate),
  amount: z.string().max(30),
  counterparty: z.string().trim().max(500).default(""),
  description: z.string().trim().max(2000).default("")
});

// A new booking has no parts yet; splitting it is a separate save, so a sent split is rejected rather than silently dropped.
const newEntryInput = entryInput.omit({
  split: true,
  remove_split: true
}).extend({
  category_id: z.string().min(1).nullable().optional(),
  split: z.never().optional(),
  remove_split: z.never().optional()
});

function validateEntry(input: z.infer<typeof entryInput> | z.infer<typeof newEntryInput>, currency: string, now: Temporal.Instant) {
  if (input.type !== "transfer" && input.transfer) {
    throw new ValidationError("Only a transfer has a target account.");
  }

  if (Temporal.PlainDate.compare(Temporal.PlainDate.from(input.date), today(now)) > 0) {
    throw new ValidationError("The booking date cannot be in the future.");
  }

  return {
    date: input.date,
    amount: minorUnits(input.amount, currency),
    counterparty: input.counterparty,
    description: input.description,
    type: input.type,
    target: target(input.transfer)
  };
}

async function automaticAssignment(entry: ReturnType<typeof validateEntry>, accountId: string, currency: string) {
  const [categorized] = categorizeEntries([{
    reference: "",
    date: entry.date,
    amount: entry.amount,
    currency,
    counterparty: entry.counterparty,
    description: entry.description
  }], await listRules(), accountId);

  return categorized;
}

/** Enters a manual booking: an omitted category applies rules; an explicit category or null records a manual assignment. */
export async function enterManualTransaction(accountId: string, payload: unknown, now = Temporal.Now.instant()) {
  const input = newEntryInput.parse(payload);
  const account = await requireWritableManualAccount(accountId, "Manual account not found.");
  const entry = validateEntry(input, account.currency, now);

  if (input.category_id && !(await categoryExists(input.category_id))) {
    throw new ValidationError("Category does not exist.");
  }

  const automatic = input.category_id === undefined;
  const assignment = automatic ? await automaticAssignment(entry, account.id, account.currency) : {
    categoryId: input.category_id ?? null,
    categoryRuleId: null
  };
  const {
    result,
    id
  } = await createManualTransaction({
    ...entry,
    accountId: account.id,
    currency: account.currency,
    categoryId: assignment.categoryId,
    categorySource: automatic ? "rule" : "manual",
    categoryRuleId: assignment.categoryRuleId
  });

  await requireSaved(result);

  return {
    id
  };
}

/** Saves the date, amount, payee, description and type of a transaction entered in Ufer. */
export async function editManualTransaction(id: string, payload: unknown, now = Temporal.Now.instant()) {
  const input = entryInput.parse(payload);
  const account = await findEntryAccount(id);

  if (!account) {
    throw new HttpError(404, "Transaction not found.");
  }

  const entry = validateEntry(input, account.currency, now);

  const rules = prepareRules(await listRules());
  const categoryFor = (text: RuleText) => ruleAssignment(text, rules);
  const change = await splitChange(input);

  await requireSaved(await withBankSyncLease(account.bankLinked, () => updateManualTransaction(id, entry, categoryFor, account.bankLinked, change)));

  return {
    ok: true
  };
}

/** A sync moves a bank-linked account's opening balance, so changing its opening balance or adjustments waits for a running sync instead of overwriting that move. */
async function withBankSyncLease(bankLinked: boolean, write: () => Promise<ManualEntryResult>) {
  if (!bankLinked) {
    return write();
  }

  return withLease(syncLease, "A sync is running. Change the booking after it has finished.", write);
}

/** Deletes a booking a file import saved on a manual account; the decision and the write share one transaction. */
function deleteImportedTransaction(id: string, at: string) {
  return refusable(async tx => {
    const subject = await findSubject(tx, id);

    if (!subject) {
      return "not_found";
    }

    const refusal = deletionRefusal(subject, await findCounterpart(tx, subject));

    if (refusal) {
      return refusal;
    }

    await markDeleted(tx, subject, at);

    return "saved";
  });
}

/** Deletes a transaction entered in Ufer or imported from a file into a manual account; later imports skip a deleted file row. */
export async function removeTransaction(id: string, now = Temporal.Now.instant()) {
  const account = await findEntryAccount(id);

  // Imports and syncs decide on the stored file bookings, so deleting one waits for both.
  if (account && !account.entered) {
    await requireSaved(await withLease(syncLease, "A sync or import is running. Delete the transaction after it has finished.", () => deleteImportedTransaction(id, now.toString())));

    return {
      ok: true
    };
  }

  await requireSaved(await withBankSyncLease(account?.bankLinked ?? false, () => deleteManualTransaction(id, account?.bankLinked ?? false)));

  return {
    ok: true
  };
}

/** Hides an imported booking from balances and reports, or shows it again; later syncs and imports keep it hidden. */
export async function hideTransaction(id: string, hidden: boolean, now = Temporal.Now.instant()) {
  await requireSaved(await setTransactionHidden(id, hidden, now.toString()));

  return {
    hidden
  };
}

export async function transferOptions(id: string) {
  const options = await readTransferOptions(id);

  if (!options) {
    throw new HttpError(404, "Transaction not found.");
  }

  return options;
}

/** One booking as the transaction list shows it, for opening it from elsewhere such as a brokerage trade. */
export async function readBooking(id: string) {
  const booking = await readTransaction(id);

  if (!booking) {
    throw new HttpError(404, "Transaction not found.");
  }

  return booking;
}
