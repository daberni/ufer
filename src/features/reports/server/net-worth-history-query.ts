import { Temporal } from "temporal-polyfill";
import { listAccounts, readBalanceHistory, readBrokerageValuations } from "@/features/accounts/server/account-queries";
import { netWorthCategory } from "@/features/accounts/net-worth-categories";
import { today } from "@/lib/time";
import { netWorthOn, netWorthSeries, sampleDates, type AccountBalanceSeries, type NetWorthHistory } from "@/features/reports/net-worth-series";

/** The balance series of the accounts that count toward net worth in a currency; a brokerage account is valued only on the given dates instead of on every date its daily history changes. With an account ID, only that account's series. */
async function netWorthAccounts(currency: string, dates: string[], now: Temporal.Instant, accountId: string | null = null): Promise<AccountBalanceSeries[]> {
  const selected = (await listAccounts(now)).filter(account => accountId === null || account.id === accountId);
  const relevant = selected.filter(account => account.currency === currency && netWorthCategory(account.kind) !== null);
  const valuations = await readBrokerageValuations(relevant.filter(account => account.kind === "brokerage").map(account => account.id), dates);

  return Promise.all(relevant.map(async account => ({
    kind: account.kind,
    currency: account.currency,
    current_minor: account.balance_minor,
    balances: valuations.get(account.id) ?? (await readBalanceHistory(account.id, now)).balances
  })));
}

/** Monthly net worth over the last year from the same accounts and balances as the current net-worth figure. */
export async function readNetWorthHistory(currency: string, now = Temporal.Now.instant()): Promise<NetWorthHistory> {
  const endDate = today(now).toString();
  const accounts = await netWorthAccounts(currency, sampleDates(endDate), now);

  return {
    currency,
    points: netWorthSeries(accounts, currency, endDate)
  };
}

/** Net worth at the end of each date, or only the given account's part of it, from the same accounts and balances as the net-worth figure; today and later dates use the current balances. */
export async function readNetWorthOn(currency: string, dates: string[], accountId: string | null, now = Temporal.Now.instant()) {
  const endDate = today(now).toString();
  // Balances are looked up as the latest entry up to a date, so the valuation dates must be ascending.
  const accounts = await netWorthAccounts(currency, [...new Set(dates)].sort(), now, accountId);

  return dates.map(date => netWorthOn(accounts, currency, date, endDate).amount_minor);
}
