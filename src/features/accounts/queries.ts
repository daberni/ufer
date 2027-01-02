"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Temporal } from "temporal-polyfill";
import { apiGet } from "@/client/api";
import { queryKeys } from "@/client/query-keys";
import type { Account, BalanceHistory, NetWorth } from "@/features/accounts/types";
import { accountKinds } from "@/features/accounts/account-kinds";

const expiryWarning = Temporal.Duration.from({
  hours: 7 * 24
});

export function useAccounts() {
  return useQuery({
    queryKey: queryKeys.accounts(),
    queryFn: ({ signal }) => apiGet<Account[]>("accounts", undefined, signal)
  });
}

export function useBalanceHistory(accountId: string) {
  return useQuery({
    queryKey: queryKeys.balanceHistory(accountId),
    queryFn: ({ signal }) => apiGet<BalanceHistory>(`accounts/${encodeURIComponent(accountId)}/balance`, undefined, signal)
  });
}

export function useNetWorth(currency: string) {
  return useQuery({
    queryKey: queryKeys.reports.netWorthIn(currency),
    queryFn: ({ signal }) => apiGet<NetWorth>("reports/net-worth", {
      currency
    }, signal),
    placeholderData: keepPreviousData
  });
}

/** Manual accounts that take bookings: entries, transfers, imports and closings. A brokerage account holds securities instead (ADR 012). */
export function bookableManualAccounts(accounts: Account[]) {
  return accounts.filter(account => account.provider === "manual" && account.kind !== "brokerage");
}

/** Whether a file import can target the account: an active account whose balance is the sum of its transactions, so never a brokerage account (ADR 012). */
export function acceptsFileImport(account: Account) {
  return account.archived_at === null && (accountKinds as readonly string[]).includes(account.kind);
}

/** Accounts that are not archived, as offered in lists and pickers. */
export function activeAccounts(accounts: Account[]) {
  return accounts.filter(account => account.archived_at === null);
}

/** The accounts an account filter offers: those in the currency, archived ones included since their bookings still count, and the selected one in any currency, so the filter always names what it shows. */
export function filterableAccounts(accounts: Account[], currency: string, selected: string) {
  return accounts.filter(account => account.currency === currency || account.id === selected);
}

/** The account groupings the dashboard shows for a display currency; archived and detached bank accounts do not sync, so they offer no sync or expiry reminder. */
export function accountGroups(accounts: Account[], currency: string, now = Temporal.Now.instant()) {
  const bankAccounts = activeAccounts(accounts).filter(account => account.provider === "enable_banking" && account.requisition_id !== null);
  const warningThreshold = now.add(expiryWarning);
  const expiresSoon = (validUntil: string) => Temporal.Instant.compare(Temporal.Instant.from(validUntil), warningThreshold) < 0;

  return {
    // The selected currency stays offered when no account uses it, so a bookmarked currency can still be switched away from.
    currencies: [...new Set([...accounts.map(account => account.currency), currency])].sort(),
    currencyAccounts: activeAccounts(accounts).filter(account => account.currency === currency),
    // Reports include archived accounts, so their presence decides whether a currency has figures to show.
    reportedAccounts: accounts.filter(account => account.currency === currency),
    // Brokerage accounts take no bookings, so they are no manual account for entries or transfers.
    manualAccounts: bookableManualAccounts(activeAccounts(accounts)),
    bankAccounts,
    expiring: bankAccounts.filter(account => account.valid_until && expiresSoon(account.valid_until))
  };
}

/** A currency choice is offered only when there is more than one currency to choose from. */
export function showsCurrencySelect(currencies: string[]) {
  return currencies.length > 1;
}
