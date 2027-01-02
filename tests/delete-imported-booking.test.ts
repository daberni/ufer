import assert from "node:assert/strict";
import { test } from "node:test";
import { and, eq, isNotNull } from "drizzle-orm";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { importMappedRows } from "../src/features/imports/server/mapped-import-service";
import { hideTransaction, readBooking, removeTransaction, updateTransactionCategory, updateTransactionDetails } from "../src/features/transactions/server/transaction-service";
import { readTransactionPage } from "../src/features/transactions/server/transaction-list-query";
import { findManualAssignments, findUncorrectedTransactions } from "../src/features/transactions/server/rule-booking-repository";
import { readCategoryUsage } from "../src/features/categorization/server/category-repository";
import { readSettlementCandidates } from "../src/features/securities/server/security-repository";
import { dashboardFilters } from "../src/server/http/dashboard-filters";
import { linkTradeSettlement } from "../src/features/securities/server/trade-settlement-service";
import { syncLease, withLease } from "../src/server/jobs/lease";
import { balanceOf, depot, isolatedDatabase, now, rejectsWith, security, settlementAccount, syncBooking, trade } from "./fixtures/brokerage";
import { importRow } from "./fixtures/import-rows";

function importInto(accountId: string, rows: ReturnType<typeof importRow>[], confirm = true, decisions: unknown[] = []) {
  return importMappedRows({
    import_id: "00000000-0000-4000-8000-000000000507",
    rows,
    targets: [{
      source: "",
      account_id: accountId
    }],
    decisions,
    confirm
  }, now);
}

function deletedBookings(db: Database) {
  return db.select().from(schema.transactions).where(isNotNull(schema.transactions.deleted_at));
}

async function bookingOf(db: Database, accountId: string, payee: string) {
  const booking = await db.select().from(schema.transactions).where(and(eq(schema.transactions.account_id, accountId), eq(schema.transactions.counterparty, payee))).get();

  assert.ok(booking, `No booking of ${payee}`);

  return booking;
}

test("a deleted imported booking stays away when its file is imported again, while its twin and a similar row are untouched", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();
  const rows = [
    importRow(2, "2026-09-10", "-4.50", "Synthetic Cafe"),
    importRow(3, "2026-09-10", "-4.50", "Synthetic Cafe", {
      occurrence: 1
    }),
    importRow(4, "2026-09-11", "-4.50", "Synthetic Cafe Terrace")
  ];

  await importInto(account, rows);
  const before = await balanceOf(account);
  const [first] = await db.select().from(schema.transactions).where(and(eq(schema.transactions.account_id, account), eq(schema.transactions.counterparty, "Synthetic Cafe")));

  await removeTransaction(first.id);
  assert.equal(await balanceOf(account), (before ?? 0) + 4_50);

  // An overlapping file holds the deleted row without its neighbours: it must not take over a similar booking instead.
  for (const file of [rows, rows.slice(0, 2)]) {
    const checked = await importInto(account, file, false);

    assert.equal(checked.deletedLines.length, 1);
    assert.equal(checked.newRows, 0);
    assert.equal(checked.updatedRows, 0);

    const confirmed = await importInto(account, file, true, [{
      line: checked.deletedLines[0],
      action: "create"
    }]);

    assert.deepEqual(confirmed.deletedLines, checked.deletedLines);
    assert.equal(confirmed.newRows, 0);
    assert.equal(confirmed.updatedRows, 0);
    assert.equal(await balanceOf(account), (before ?? 0) + 4_50);
  }

  // The deletion belongs to the account, so another account still takes the row.
  assert.equal((await importInto(await settlementAccount(), rows)).newRows, 3);
});

test("a row identified by its export ID stays deleted when its text changes, and the parts of a deleted split count nowhere", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();
  const split = importRow(2, "2026-09-10", "-30.00", "Synthetic Market", {
    id: "export-1",
    parts: [{
      category: "Groceries",
      amount: "-20.00"
    }, {
      category: "Household",
      amount: "-10.00"
    }]
  });

  await importInto(account, [split]);
  assert.equal((await db.select().from(schema.transactionSplits)).length, 2);
  await removeTransaction((await bookingOf(db, account, "Synthetic Market")).id);
  const groceries = await db.select().from(schema.categories).where(eq(schema.categories.name, "Groceries")).get();

  assert.ok(groceries);
  assert.equal((await readCategoryUsage(groceries.id))?.transactions, 0);

  const again = await importInto(account, [{
    ...split,
    payee: "Renamed Market"
  }]);

  assert.deepEqual(again.deletedLines, [2]);
  assert.equal(again.newRows, 0);
});

test("a booking of the retired importer is recognized by its content after deletion", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();

  await db.insert(schema.transactions).values({
    id: "legacy",
    account_id: account,
    provider_reference: "csv:legacy-1",
    date: "2026-09-10",
    amount_minor: -12_00,
    currency: "EUR",
    counterparty: "Synthetic Bakery",
    description: "Bread",
    type: "expense"
  });
  await removeTransaction("legacy");

  const again = await importInto(account, [importRow(2, "2026-09-10", "-12.00", "Synthetic Bakery", {
    description: "Bread"
  })]);

  assert.deepEqual(again.deletedLines, [2]);
  assert.equal(again.newRows, 0);
});

test("identical bookings of the retired importer are each remembered when deleted", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();

  for (const id of ["legacy-1", "legacy-2"]) {
    await db.insert(schema.transactions).values({
      id,
      account_id: account,
      provider_reference: `csv:${id}`,
      date: "2026-09-10",
      amount_minor: -12_00,
      currency: "EUR",
      counterparty: "Synthetic Bakery",
      type: "expense"
    });
  }

  const rows = [importRow(2, "2026-09-10", "-12.00", "Synthetic Bakery"), importRow(3, "2026-09-10", "-12.00", "Synthetic Bakery", {
    occurrence: 1
  })];

  await removeTransaction("legacy-1");
  assert.equal((await importInto(account, rows)).newRows, 0);
  await removeTransaction("legacy-2");

  const again = await importInto(account, rows);

  assert.deepEqual(again.deletedLines, [2, 3]);
  assert.equal(again.newRows, 0);
});

test("deleting one side of a transfer keeps an imported other side and removes the counterpart Ufer created", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();
  const other = await settlementAccount();

  await importInto(account, [importRow(2, "2026-09-10", "-100.00", "To savings", {
    type: "transfer"
  }), importRow(3, "2026-09-20", "-70.00", "To cash")]);
  await importInto(other, [importRow(2, "2026-09-10", "100.00", "From checking", {
    type: "transfer"
  })]);

  const linked = await bookingOf(db, account, "To savings");

  assert.ok(linked.transfer_id);
  await removeTransaction(linked.id);
  const remaining = await bookingOf(db, other, "From checking");

  assert.equal(remaining.type, "transfer");
  assert.equal(remaining.transfer_id, null);

  const source = await bookingOf(db, account, "To cash");
  const otherBalance = await balanceOf(other) ?? 0;

  await updateTransactionDetails(source.id, {
    type: "transfer",
    transfer: {
      account_id: other
    }
  });
  assert.equal(await balanceOf(other), otherBalance + 70_00);
  await removeTransaction(source.id);
  assert.equal(await balanceOf(other), otherBalance);
});

test("a booking linked by hand to a trade, a synced booking, an archived account's booking and a running sync refuse deletion", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const etf = await security();

  await importInto(cash, [importRow(2, "2026-09-10", "-1000.00", "Order Synthetic World ETF"), importRow(3, "2026-09-12", "-5.00", "Synthetic Kiosk")]);
  const order = await bookingOf(db, cash, "Order Synthetic World ETF");
  const { id: tradeId } = await trade(await depot(), {
    security_id: etf,
    date: "2026-09-10",
    side: "buy",
    quantity: "10",
    price: "100.00",
    settlement: {
      account_id: cash
    }
  });

  await linkTradeSettlement(tradeId, {
    transaction_id: order.id
  });
  await rejectsWith(removeTransaction(order.id), 409);

  const synced = await syncBooking(db, "1", "2026-09-10", -20_00);

  await assert.rejects(removeTransaction(synced.id), /Exclude this one instead/);

  const kiosk = await bookingOf(db, cash, "Synthetic Kiosk");

  await withLease(syncLease, "busy", () => rejectsWith(removeTransaction(kiosk.id), 409));
  await db.update(schema.accounts).set({
    archived_at: "2026-10-01T00:00:00Z"
  }).where(eq(schema.accounts.id, cash));
  await rejectsWith(removeTransaction(kiosk.id), 409);
  assert.equal((await deletedBookings(db)).length, 0);
});

test("on a bank-linked account the server refuses deletion, also of a counterpart Ufer created there, and the balances stay", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();
  const connected = await settlementAccount();

  await syncBooking(db, "bank-1", "2026-09-10", -20_00);
  await importInto("checking", [importRow(2, "2026-08-01", "-300.00", "Old rent"), importRow(3, "2026-09-12", "-7.00", "Later kiosk")]);
  await importInto(account, [importRow(2, "2026-09-20", "-70.00", "To savings")]);
  await updateTransactionDetails((await bookingOf(db, account, "To savings")).id, {
    type: "transfer",
    transfer: {
      account_id: connected
    }
  });
  await db.update(schema.accounts).set({
    provider: "enable_banking"
  }).where(eq(schema.accounts.id, connected));

  const before = await db.select().from(schema.transactions);

  for (const [accountId, payee] of [["checking", "Old rent"], ["checking", "Later kiosk"], [account, "To savings"]]) {
    await assert.rejects(removeTransaction((await bookingOf(db, accountId, payee)).id), /Exclude this one instead/);
  }

  assert.deepEqual(await db.select().from(schema.transactions), before);
  assert.equal((await deletedBookings(db)).length, 0);
});

test("a deleted booking is found nowhere: not in the list, rules, category usage or trade candidates, and not by its ID", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();

  await db.delete(schema.transactions);
  await importInto(account, [
    importRow(2, "2026-09-10", "-30.00", "Synthetic Market", {
      category: "Groceries"
    }),
    importRow(3, "2026-09-11", "-12.00", "Synthetic Kiosk")
  ]);
  const categoryId = (await db.select().from(schema.categories).where(eq(schema.categories.name, "Groceries")).get())?.id;

  assert.ok(categoryId);
  const market = await bookingOf(db, account, "Synthetic Market");
  const kiosk = await bookingOf(db, account, "Synthetic Kiosk");

  await updateTransactionCategory(market.id, {
    category_id: categoryId
  });

  const filters = dashboardFilters(new URLSearchParams({
    period: "2026-09",
    account
  }));
  const listed = async () => (await readTransactionPage(filters, null)).transactions.map(transaction => transaction.id);
  const candidates = async () => (await readSettlementCandidates("EUR", -30_00, "2026-09-10")).map(candidate => candidate.id);

  assert.deepEqual((await listed()).toSorted(), [market.id, kiosk.id].toSorted());
  assert.deepEqual(await candidates(), [market.id]);
  assert.equal((await readCategoryUsage(categoryId))?.transactions, 1);

  await removeTransaction(market.id);
  await removeTransaction(kiosk.id);

  const page = await readTransactionPage(filters, null);

  assert.equal(page.transactionCount, 0);
  assert.equal(page.hasTransactions, false);
  assert.deepEqual(await candidates(), []);
  assert.equal((await readCategoryUsage(categoryId))?.transactions, 0);
  assert.deepEqual(await findManualAssignments(db), []);
  assert.deepEqual(await findUncorrectedTransactions(db), []);

  await rejectsWith(readBooking(market.id), 404);
  await rejectsWith(hideTransaction(market.id, false), 404);
  await rejectsWith(removeTransaction(market.id), 404);
  await rejectsWith(updateTransactionCategory(market.id, {
    category_id: null
  }), 404);
  assert.equal(await balanceOf(account) ?? 0, 0);
});

test("a bank sync does not take over a deleted file booking, so the bank's own booking appears", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();

  await importInto(account, [importRow(2, "2026-09-10", "-20.00", "Example counterparty", {
    description: "Synthetic bank-1"
  })]);
  const imported = await bookingOf(db, account, "Example counterparty");

  await removeTransaction(imported.id);
  // The manual account is connected to a bank since, which then delivers the same booking.
  await db.update(schema.transactions).set({
    account_id: "checking"
  }).where(eq(schema.transactions.id, imported.id));

  const synced = await syncBooking(db, "bank-1", "2026-09-10", -20_00);

  assert.notEqual(synced.id, imported.id);
  assert.equal(synced.deleted_at, null);
  assert.equal(synced.suppressed_at, null);
});
