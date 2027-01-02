"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useAppStore, useAppStoreApi } from "./app-store";
import { accountHref, allTransactionsHref, holdingFromPathname, holdingHref, archivedAccountsOpen, viewQuery, isPeriodAware, periodScope, viewFromPathname, viewHref, viewPaths, withQueryChanges, type Section, type ViewQuery, type ViewQueryChanges, type View } from "./app-location";
import { monthPeriod, type Period } from "@/lib/period";
import { Temporal } from "temporal-polyfill";
import type { PeriodRange } from "@/lib/period-range";

/*
 * Typed access to the dashboard URL. Hooks read single parameters for rendering; setters are plain functions that read window.location when called, so components that only change the URL do not subscribe to it. Next.js integrates pushState and replaceState into its router, so the hooks follow these writes as well as links and Back/Forward.
 */

export function useView(): View {
  return viewFromPathname(usePathname());
}

/** The security of the holding the current path shows; empty on every other path. */
export function useHoldingSecurity() {
  return holdingFromPathname(usePathname())?.securityId ?? "";
}

/** The period and currency parameters: the URL's on views that have them, otherwise the last ones selected. */
export function usePeriodScope() {
  const view = useView();
  const searchParams = useSearchParams();
  const remembered = useAppStore(state => state.periodScope);

  return isPeriodAware(view) ? periodScope(searchParams) : remembered;
}

/** Every parameter the current view's data depends on; the transaction list filters are empty outside the transactions view, except the account, which the insights share. */
export function useViewQuery(): ViewQuery {
  const pathname = usePathname();
  const scope = usePeriodScope();
  const searchParams = useSearchParams();
  const search = searchParams.toString();

  return useMemo(() => viewQuery(pathname, scope, new URLSearchParams(search)), [pathname, scope, search]);
}

function useViewParameter<K extends keyof ViewQuery>(key: K): ViewQuery[K] {
  return useViewQuery()[key];
}

export function usePeriod() {
  return useViewParameter("period");
}

/** The transaction list's range; null for all months and outside the transactions view. */
export function useListRange() {
  return useViewParameter("range");
}

export function useCurrency() {
  return useViewParameter("currency");
}

export function useSearchFilter() {
  return useViewParameter("search");
}

export function useAccountFilter() {
  return useViewParameter("account");
}

export function useCategoryFilter() {
  return useViewParameter("category");
}

export function useTypeFilter() {
  return useViewParameter("type");
}

export function useSyncRunFilter() {
  return useViewParameter("syncRun");
}

export function usePage() {
  return useViewParameter("page");
}

/** Links to other views carry the period of the views that have one. */
export function useViewHref() {
  const scope = usePeriodScope();

  return useCallback((view: Section) => viewHref(view, scope), [scope]);
}

/** An account's details with the current period. */
export function useAccountHref() {
  const scope = usePeriodScope();

  return useCallback((id: string) => accountHref(id, scope), [scope]);
}

/** A brokerage holding's page with the current period, like an account's details. */
export function useHoldingHref() {
  const scope = usePeriodScope();

  return useCallback((accountId: string, securityId: string) => holdingHref(accountId, securityId, scope), [scope]);
}

/** The transactions view filtered to one account, in the account's currency, for search and category filters. */
export function useAccountTransactionsHref() {
  const scope = usePeriodScope();

  return useCallback((account: {
    id: string;
    currency: string;
  }) => withQueryChanges(viewPaths.transactions, scope, {
    account: account.id,
    currency: account.currency
  }), [scope]);
}

/** The transactions of one month ("YYYY-MM") in the current currency, as when choosing that month in the period controls. */
export function useMonthTransactionsHref() {
  const scope = usePeriodScope();

  return useCallback((month: string) => withQueryChanges(viewPaths.transactions, scope, {
    period: monthPeriod(Temporal.PlainYearMonth.from(month)),
    page: 1
  }), [scope]);
}

/** The transactions view over all months in the current currency. */
export function useAllTransactionsHref() {
  const scope = usePeriodScope();

  return useMemo(() => allTransactionsHref(scope), [scope]);
}

/** A run's transactions; the period stays in the URL so clearing the run returns to it. */
export function useSyncRunHref() {
  const scope = usePeriodScope();

  return useCallback((id: string) => withQueryChanges(viewPaths.transactions, scope, {
    syncRun: id
  }), [scope]);
}

/** Navigates to another view with the current period, without subscribing the caller to the URL. */
export function useChangeView() {
  const router = useRouter();
  const store = useAppStoreApi();

  return useCallback((view: Section) => {
    const current = viewFromPathname(window.location.pathname);
    const scope = isPeriodAware(current) ? periodScope(new URLSearchParams(window.location.search)) : store.getState().periodScope;

    router.push(viewHref(view, scope));
  }, [router, store]);
}

// Filter and page changes stay on the current view; typing a search replaces its history entry instead of adding one per keystroke.
function updateQuery(changes: ViewQueryChanges, entry: "push" | "replace") {
  const current = `${window.location.pathname}${window.location.search}`;
  const next = withQueryChanges(window.location.pathname, window.location.search, changes);

  if (next === current) {
    return;
  }

  if (entry === "push") {
    window.history.pushState(null, "", next);
  } else {
    window.history.replaceState(null, "", next);
  }
}

/** Selects a month or all months, or on the transaction list a range of any interval. */
export function selectPeriod(period: Period | PeriodRange) {
  updateQuery({
    period,
    page: 1
  }, "push");
}

/** Selects a display currency. An account has one currency, so a selected account is cleared instead of leaving every figure empty. */
export function setCurrency(currency: string) {
  updateQuery({
    currency,
    account: "",
    page: 1
  }, "push");
}

export function setSearch(search: string) {
  updateQuery({
    search,
    page: 1
  }, "replace");
}

export function setAccountFilter(account: string) {
  updateQuery({
    account,
    page: 1
  }, "push");
}

/** Drops an account filter that names no account, such as a deleted one from a bookmark, in place. It goes through the router because it can run on the first render, before Next.js follows history writes. */
export function useDropAccountFilter() {
  const router = useRouter();

  return useCallback(() => {
    router.replace(withQueryChanges(window.location.pathname, window.location.search, {
      account: ""
    }), {
      scroll: false
    });
  }, [router]);
}

export function setCategoryFilter(category: string) {
  updateQuery({
    category,
    page: 1
  }, "push");
}

export function setTypeFilter(type: string) {
  updateQuery({
    type,
    page: 1
  }, "push");
}

/** Clears the list's search and filters, keeping its period. */
export function resetListFilters() {
  updateQuery({
    search: "",
    account: "",
    category: "",
    type: "",
    page: 1
  }, "push");
}

export function setSyncRun(syncRun: string) {
  updateQuery({
    syncRun,
    page: 1
  }, "push");
}

export function setPage(page: number) {
  updateQuery({
    page
  }, "push");
}

/** Corrects a page past the last one, from a bookmark or after the matching count shrank, in place. */
export function replacePage(page: number) {
  updateQuery({
    page
  }, "replace");
}

export function useArchivedAccountsOpen() {
  return archivedAccountsOpen(useSearchParams());
}

/** Opening or closing the archived accounts replaces the history entry, so Back leaves the accounts view instead of toggling the section. */
export function setArchivedAccountsOpen(open: boolean) {
  updateQuery({
    archived: open
  }, "replace");
}
