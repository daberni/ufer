import { canonicalAmount } from "@/lib/money";
import type { TransactionType } from "@/lib/transaction-types";

/** The type an amount suggests until the person chooses one: money in is income, money out an expense. */
export function suggestedType(amount: string, locale: string): TransactionType | null {
  const value = canonicalAmount(amount, locale);

  if (value === null) {
    return null;
  }

  if (value.startsWith("-")) {
    return "expense";
  }

  return /[1-9]/.test(value) ? "income" : null;
}
