import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, lte, ne, not, notLike, or, sql, type SQL } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import type { DatabaseTransaction } from "@/server/database/connection";
import { accounts, balanceSnapshots, transactions } from "@/server/database/schema";
import { comparableBankBalanceTypes } from "@/lib/bank-balance-types";
import { createdCounterpartPrefix, fileReferencePrefix, manualEntryPrefix, tradeSettlementPrefix } from "@/lib/booking-references";

/** A balance the bank reported for the end of a date. */
export type ReportedBalance = {
  amount: number;
  date: string;
};

function dayBefore(date: string) {
  return Temporal.PlainDate.from(date).subtract({
    days: 1
  }).toString();
}

/**
 * Keeps a bank-linked account's opening balance in front of its bookings, inside the caller's write transaction.
 * Without an opening balance, the reported balance books one for the difference to the visible bookings through its date, dated before the oldest booking.
 * Bookings that arrive dated, and booked by the bank, on or before an existing opening balance were part of it: they reduce it by their sum and it moves before them, so the current balance stays the same.
 * `arrived` selects the rows this write inserted; a redelivered booking whose date moved before the opening balance was already counted: the opening balance moves before it without absorbing it again.
 */
export async function anchorOpeningBalance(tx: DatabaseTransaction, accountId: string, reported: ReportedBalance, arrived: SQL | undefined) {
  const opening = await tx.select({
    id: transactions.id,
    date: transactions.date,
    amount: transactions.amount_minor
  }).from(transactions).where(and(eq(transactions.account_id, accountId), eq(transactions.type, "opening_balance"))).orderBy(asc(transactions.date)).get();

  if (!opening) {
    await bookOpeningBalance(tx, accountId, reported);

    return;
  }

  await moveBefore(tx, accountId, opening, arrived);
}

/** Keeps a bank-linked account's opening balance in front of bookings imported from a file, inside the caller's write transaction; manual accounts and accounts without an opening balance are left as they are. */
export async function keepBankOpeningBalanceFirst(tx: DatabaseTransaction, accountId: string, arrived: SQL | undefined) {
  const opening = await tx.select({
    id: transactions.id,
    date: transactions.date,
    amount: transactions.amount_minor
  }).from(transactions).innerJoin(accounts, eq(accounts.id, transactions.account_id)).where(and(eq(transactions.account_id, accountId), eq(transactions.type, "opening_balance"), ne(accounts.provider, "manual"))).orderBy(asc(transactions.date)).get();

  if (opening) {
    await moveBefore(tx, accountId, opening, arrived);
  }
}

/** Bookings a bank delivered, by exclusion, since banks choose their own references. */
const fromBank = and(...[manualEntryPrefix, createdCounterpartPrefix, tradeSettlementPrefix, fileReferencePrefix].map(prefix => notLike(transactions.provider_reference, `${prefix}%`)));

/**
 * Returns the amounts of bookings about to be deleted (`leaving`) to a bank-linked account's opening balance where it was reduced by them, inside the caller's write transaction, so the current balance stays the same.
 * The opening balance then moves to the day before the oldest remaining booking, so importing the history again is absorbed again. Bookings it was not reduced by simply leave the balance; manual accounts are left as they are.
 */
export async function returnToBankOpeningBalance(tx: DatabaseTransaction, accountId: string, leaving: SQL) {
  const opening = await tx.select({
    id: transactions.id,
    date: transactions.date,
    amount: transactions.amount_minor
  }).from(transactions).innerJoin(accounts, eq(accounts.id, transactions.account_id)).where(and(eq(transactions.account_id, accountId), eq(transactions.type, "opening_balance"), ne(accounts.provider, "manual"))).orderBy(asc(transactions.date)).get();

  if (!opening) {
    return;
  }

  const ofAccount = and(eq(transactions.account_id, accountId), ne(transactions.id, opening.id));
  const returning = await tx.select({
    count: sql<number>`COUNT(*)`.mapWith(Number),
    visible: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.suppressed_at} IS NULL THEN ${transactions.amount_minor} ELSE 0 END),0)`.mapWith(Number)
  }).from(transactions).where(and(ofAccount, leaving, eq(transactions.in_opening_balance, 1))).get();

  if (!returning?.count) {
    return;
  }

  const delivered = await tx.select({
    oldest: sql<string | null>`MIN(${transactions.date})`
  }).from(transactions).where(and(ofAccount, fromBank)).get();
  const reported = await tx.select({
    oldest: sql<string | null>`MIN(${balanceSnapshots.observed_at})`
  }).from(balanceSnapshots).where(and(eq(balanceSnapshots.account_id, accountId), eq(balanceSnapshots.source, "sync"), or(isNull(balanceSnapshots.bank_balance_type), inArray(balanceSnapshots.bank_balance_type, comparableBankBalanceTypes)))).get();
  const remaining = await tx.select({
    oldest: sql<string | null>`MIN(${transactions.date})`
  }).from(transactions).where(and(ofAccount, not(leaving))).get();
  // Never later than the bank's own history reaches: before its oldest booking and no later than its first reported booked balance.
  const date = [delivered?.oldest ? dayBefore(delivered.oldest) : null, reported?.oldest, remaining?.oldest ? dayBefore(remaining.oldest) : null].filter((limit): limit is string => Boolean(limit)).sort()[0];

  await tx.update(transactions).set({
    date: date ?? opening.date,
    amount_minor: opening.amount + returning.visible
  }).where(eq(transactions.id, opening.id));
}

async function moveBefore(tx: DatabaseTransaction, accountId: string, opening: {
  id: string;
  date: string;
  amount: number;
}, arrived: SQL | undefined) {
  const older = and(eq(transactions.account_id, accountId), ne(transactions.id, opening.id), lte(transactions.date, opening.date), arrived);
  // The opening balance contains only what the bank had booked by then; a booking valued earlier but booked later moves it without reducing it.
  const contained = sql`${transactions.suppressed_at} IS NULL AND COALESCE(${transactions.booking_date},${transactions.date})<=${opening.date}`;
  const absorbed = arrived ? await tx.select({
    oldest: sql<string | null>`MIN(${transactions.date})`,
    visible: sql<number>`COALESCE(SUM(CASE WHEN ${contained} THEN ${transactions.amount_minor} ELSE 0 END),0)`.mapWith(Number)
  }).from(transactions).where(older).get() : undefined;
  // A stored booking a redelivery re-dated before the opening balance was already part of it: the opening balance moves before it without changing its amount.
  const redated = await tx.select({
    oldest: sql<string | null>`MIN(${transactions.date})`
  }).from(transactions).where(and(eq(transactions.account_id, accountId), ne(transactions.id, opening.id), lt(transactions.date, opening.date))).get();
  const oldest = [absorbed?.oldest, redated?.oldest].filter((date): date is string => Boolean(date)).sort()[0];

  if (absorbed?.oldest) {
    await tx.update(transactions).set({
      in_opening_balance: 1
    }).where(and(older, contained));
  }

  if (oldest) {
    await tx.update(transactions).set({
      date: dayBefore(oldest),
      amount_minor: opening.amount - (absorbed?.visible ?? 0)
    }).where(eq(transactions.id, opening.id));
  }
}

async function bookOpeningBalance(tx: DatabaseTransaction, accountId: string, reported: ReportedBalance) {
  const account = await tx.select({
    currency: accounts.currency
  }).from(accounts).where(eq(accounts.id, accountId)).get();

  if (!account) {
    return;
  }

  const visible = and(eq(transactions.account_id, accountId), isNull(transactions.suppressed_at));
  // The reported balance contains what the bank booked through its date, by the bank's booking date rather than the value date.
  const contained = sql`COALESCE(${transactions.booking_date},${transactions.date})<=${reported.date}`;
  const booked = await tx.select({
    oldest: sql<string | null>`MIN(${transactions.date})`,
    throughDate: sql<number>`COALESCE(SUM(CASE WHEN ${contained} THEN ${transactions.amount_minor} ELSE 0 END),0)`.mapWith(Number)
  }).from(transactions).where(visible).get();
  const beforeBookings = booked?.oldest ? dayBefore(booked.oldest) : reported.date;
  const id = randomUUID();

  await tx.update(transactions).set({
    in_opening_balance: 1
  }).where(and(visible, contained));
  await tx.insert(transactions).values({
    id,
    account_id: accountId,
    provider_reference: `${manualEntryPrefix}${id}`,
    date: beforeBookings < reported.date ? beforeBookings : reported.date,
    amount_minor: reported.amount - (booked?.throughDate ?? 0),
    currency: account.currency,
    counterparty: "",
    description: "",
    category_id: null,
    category_source: "manual",
    category_rule_id: null,
    type: "opening_balance",
    type_source: "manual"
  });
}
