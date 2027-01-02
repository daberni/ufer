import { HttpError } from "@/lib/errors";
import { parseCurrencyCode } from "@/lib/money";
import { parseRange, rangeContaining } from "@/lib/period-range";
import { today } from "@/lib/time";

/** The insights request: a range in its URL form (the current month when absent), a display currency and the account they are narrowed to, null for every account. */
export function insightsFilters(query: URLSearchParams) {
  const value = query.get("range");
  const range = value ? parseRange(value) : rangeContaining("month", today());

  if (!range) {
    throw new HttpError(400, "Invalid range.");
  }

  return {
    range,
    currency: parseCurrencyCode(query.get("currency") || "") || "EUR",
    accountId: query.get("account") || null
  };
}

export type InsightsFilters = ReturnType<typeof insightsFilters>;
