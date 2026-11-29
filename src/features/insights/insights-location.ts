"use client";

import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { parseRange, rangeContaining, serializeRange, type PeriodRange } from "@/lib/period-range";
import { today } from "@/lib/time";

const rangeKey = "range";
const categoryKey = "category";

/** The range the insights show without a choice: the current month. */
export function defaultRange(current = today()) {
  return rangeContaining("month", current);
}

export function isDefaultRange(range: PeriodRange, current = today()) {
  return serializeRange(range) === serializeRange(defaultRange(current));
}

/** The insights' range from the URL; the default range when absent or invalid. */
export function insightsRange(value: string | null, current = today()) {
  return (value ? parseRange(value) : null) ?? defaultRange(current);
}

export function useInsightsRange() {
  const value = useSearchParams().get(rangeKey);

  return useMemo(() => insightsRange(value), [value]);
}

/** Selects a range as a new history entry; the current month is the default and leaves the URL plain. */
export function selectRange(range: PeriodRange) {
  const params = new URLSearchParams(window.location.search);

  if (isDefaultRange(range)) {
    params.delete(rangeKey);
  } else {
    params.set(rangeKey, serializeRange(range));
  }

  const query = params.toString();
  const next = query ? `${window.location.pathname}?${query}` : window.location.pathname;

  if (next !== `${window.location.pathname}${window.location.search}`) {
    window.history.pushState(null, "", next);
  }
}

/** The category the insights are narrowed to: an ID or "uncategorized"; null for all categories. */
export function useInsightsCategory() {
  return useSearchParams().get(categoryKey) || null;
}

/** Shows all categories again, keeping the range. */
export function clearCategory() {
  const params = new URLSearchParams(window.location.search);

  params.delete(categoryKey);

  const query = params.toString();

  window.history.pushState(null, "", query ? `${window.location.pathname}?${query}` : window.location.pathname);
}
