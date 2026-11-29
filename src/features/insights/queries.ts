"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiGet, apiQuery } from "@/client/api";
import { queryKeys } from "@/client/query-keys";
import { serializeRange, type PeriodRange } from "@/lib/period-range";
import type { Insights, NetWorthChangeComparison } from "./types";
import type { TransactionPage } from "@/features/transactions/types";

export function useInsights(range: PeriodRange, currency: string) {
  const filters = {
    range: serializeRange(range),
    currency
  };

  return useQuery({
    queryKey: queryKeys.reports.insightsFor(filters),
    queryFn: ({ signal }) => apiGet<Insights>("reports/insights", filters, signal),
    placeholderData: keepPreviousData
  });
}

export function useNetWorthChange(range: PeriodRange, currency: string) {
  const filters = {
    range: serializeRange(range),
    currency
  };

  return useQuery({
    queryKey: queryKeys.reports.netWorthChangeFor(filters),
    queryFn: ({ signal }) => apiGet<NetWorthChangeComparison>("reports/net-worth/change", filters, signal),
    placeholderData: keepPreviousData
  });
}

/** The first page of bookings in the range and currency, narrowed to a category when one is given (an ID, "uncategorized" or "" for all), listed at the end of the insights. */
export function useRangeTransactions(range: PeriodRange, currency: string, category: string, type: string) {
  const filters = {
    period: "",
    range: serializeRange(range),
    currency,
    search: "",
    account: "",
    category,
    type,
    syncRun: "",
    page: 1
  };

  return useQuery({
    queryKey: queryKeys.transactions.list(filters),
    queryFn: ({ signal }) => apiQuery<TransactionPage>("transactions/query", filters, signal),
    placeholderData: keepPreviousData
  });
}
