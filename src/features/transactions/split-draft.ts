import { decimalAmount, localizedAmount, readAmount } from "@/lib/money";
import type { SplitPartEdit } from "@/features/transactions/mutations";
import type { Transaction } from "@/features/transactions/types";
import { maximumSplitParts, partAmountSupported } from "@/features/transactions/split-limits";

/** A part the person entered; its amount is text in the booking's direction and the locale's number format, so an expense's spending is positive. */
export type DraftPart = {
  key: number;
  amount: string;
  categoryId: string | null;
  note: string;
};

/** A split being edited. Parts with an empty or zero amount are ignored and not saved. */
export type SplitDraft = {
  parts: DraftPart[];
  nextKey: number;
};

/** Why the draft cannot be saved as a split yet, or `ready`. A `single` draft is one counted part that covers the booking, which is a plain category. */
export type DraftStatus = "invalid" | "under" | "over" | "single" | "ready";

export type DraftState = {
  /** Each part's signed minor units: 0 for an ignored part, null while its amount is invalid. */
  amounts: (number | null)[];
  /** Assigned by the counted parts, in the booking's direction. */
  assigned: number;
  /** Still to assign, in the booking's direction; negative when the parts exceed the booking. */
  remaining: number;
  status: DraftStatus;
  /** Whether another part fits within the part limit. */
  canAdd: boolean;
};

/** Part amounts are entered in the booking's direction: positive for an expense's spending or an income's receipt. */
function direction(transaction: Pick<Transaction, "amount_minor">) {
  return transaction.amount_minor < 0 ? -1 : 1;
}

/** An existing split's parts, or one part covering the booking with its current category. */
export function initialDraft(transaction: Pick<Transaction, "amount_minor" | "currency" | "split">, categoryId: string | null, locale: string): SplitDraft {
  const sign = direction(transaction);
  const parts = transaction.split ? transaction.split.parts.map((part, index) => ({
    key: index,
    amount: localizedAmount(part.amount_minor * sign, transaction.currency, locale),
    categoryId: part.category_id,
    note: part.note
  })) : [{
    key: 0,
    amount: localizedAmount(transaction.amount_minor * sign, transaction.currency, locale),
    categoryId,
    note: ""
  }];

  return {
    parts,
    nextKey: parts.length
  };
}

/** A part's signed minor units; 0 when empty or zero, null when invalid or beyond the supported range. */
function partAmount(part: DraftPart, transaction: Pick<Transaction, "amount_minor" | "currency">, locale: string) {
  if (part.amount.trim() === "") {
    return 0;
  }

  const reading = readAmount(part.amount, transaction.currency, locale);

  if (reading.problem) {
    return null;
  }

  const amount = reading.minor * direction(transaction);

  return partAmountSupported(amount) ? amount : null;
}

export function draftState(draft: SplitDraft, transaction: Pick<Transaction, "amount_minor" | "currency">, locale: string): DraftState {
  const sign = direction(transaction);
  const amounts = draft.parts.map(part => partAmount(part, transaction, locale));
  const assigned = amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0) * sign;
  const remaining = transaction.amount_minor * sign - assigned;
  const counted = amounts.filter(amount => amount !== null && amount !== 0).length;
  const canAdd = draft.parts.length < maximumSplitParts;
  let status: DraftStatus = "ready";

  if (amounts.includes(null)) {
    status = "invalid";
  } else if (remaining > 0) {
    status = "under";
  } else if (remaining < 0) {
    status = "over";
  } else if (counted < 2) {
    status = "single";
  }

  return {
    amounts,
    assigned,
    remaining,
    status,
    canAdd
  };
}

/** The counted parts to save, skipping parts with an empty or zero amount; only meaningful for a `ready` draft. */
export function draftEdits(draft: SplitDraft, transaction: Pick<Transaction, "amount_minor" | "currency">, locale: string): SplitPartEdit[] {
  const state = draftState(draft, transaction, locale);

  return draft.parts.flatMap((part, index) => {
    const amount = state.amounts[index];

    if (!amount) {
      return [];
    }

    return [{
      amount: decimalAmount(amount, transaction.currency),
      category_id: part.categoryId,
      note: part.note.trim()
    }];
  });
}

/** The amount a new part starts with: what is still to assign, or 0 when nothing is. */
export function nextPartAmount(state: DraftState, currency: string, locale: string) {
  return localizedAmount(Math.max(state.remaining, 0), currency, locale);
}
