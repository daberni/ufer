import { eq } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { database } from "@/server/database/connection";
import { accounts } from "@/server/database/schema";
import { HttpError } from "@/lib/errors";
import { today } from "@/lib/time";
import { comparisonSpans, precedingRanges, serializeRange, spanToJson } from "@/lib/period-range";
import { trendLength } from "@/lib/period";
import { readSpanBreakdowns, readSpanFlows, type DaySpan } from "@/features/reports/server/cash-flow-query";
import { readNetWorthOn } from "@/features/reports/server/net-worth-history-query";
import type { InsightsFilters } from "@/features/insights/server/insights-filters";
import type { Insights, NetWorthChangeComparison, SpanFlows } from "@/features/insights/types";

/** Rejects an account that does not exist, so its figures are never mistaken for an account without bookings. Archived accounts keep their history. */
async function requireAccount(accountId: string | null) {
  if (accountId === null) {
    return;
  }

  const db = await database();
  const account = await db.select({
    id: accounts.id
  }).from(accounts).where(eq(accounts.id, accountId)).get();

  if (!account) {
    throw new HttpError(404, "Account not found.");
  }
}

/** Income, expenses and both by category and by account for each span, with the span's dates. */
async function readFlows(currency: string, accountId: string | null, spans: DaySpan[]): Promise<SpanFlows[]> {
  const db = await database();
  const [flows, byAccount] = await Promise.all([readSpanFlows(db, currency, spans, accountId), readSpanBreakdowns(db, currency, spans, "account", accountId)]);

  return flows.map((flow, index) => ({
    ...spanToJson(spans[index]),
    ...flow,
    incomeByAccount: byAccount[index].income,
    expensesByAccount: byAccount[index].expenses
  }));
}

/** The day before a span starts, whose closing net worth the span's change starts from. */
function dayBefore(span: DaySpan) {
  return span.start.subtract({
    days: 1
  }).toString();
}

/** Net-worth change over each span, or null for a span that has not started. */
async function readNetWorthChanges(currency: string, accountId: string | null, spans: DaySpan[], now: Temporal.Instant) {
  const current = today(now);
  const started = spans.filter(span => Temporal.PlainDate.compare(span.start, current) <= 0);
  const dates = started.flatMap(span => [dayBefore(span), span.end.toString()]);
  const values = dates.length ? await readNetWorthOn(currency, dates, accountId, now) : [];

  return spans.map(span => {
    const index = started.indexOf(span);

    return index === -1 ? null : values[index * 2 + 1] - values[index * 2];
  });
}

/**
 * Income and expenses for the selected range and the intervals before it, with the comparison against the previous interval; while the range still runs, both compared spans cover the same number of days. An account narrows every figure to its bookings.
 */
export async function readInsights({
  range,
  currency,
  accountId
}: InsightsFilters, now = Temporal.Now.instant()): Promise<Insights> {
  await requireAccount(accountId);

  const comparison = comparisonSpans(range, today(now));
  // The compared spans are read on their own: the running range's days and the previous interval's first days need not be adjacent.
  const [columns, [current], [previous]] = await Promise.all([
    readFlows(currency, accountId, precedingRanges(range, trendLength)),
    readFlows(currency, accountId, [comparison.current]),
    readFlows(currency, accountId, [comparison.previous])
  ]);

  return {
    range: serializeRange(range),
    currency,
    columns,
    comparison: {
      partial: comparison.partial,
      current,
      previous
    }
  };
}

/** Net-worth change, or one account's balance change, over the same compared spans as the insights' income and expenses. */
export async function readNetWorthChange({
  range,
  currency,
  accountId
}: InsightsFilters, now = Temporal.Now.instant()): Promise<NetWorthChangeComparison> {
  await requireAccount(accountId);

  const comparison = comparisonSpans(range, today(now));
  const [current, previous] = await readNetWorthChanges(currency, accountId, [comparison.current, comparison.previous], now);

  return {
    range: serializeRange(range),
    currency,
    current,
    previous
  };
}
