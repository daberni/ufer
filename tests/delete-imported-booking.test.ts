import assert from "node:assert/strict";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { importMappedRows } from "../src/features/imports/server/mapped-import-service";
import { removeTransaction, updateTransactionDetails } from "../src/features/transactions/server/transaction-service";
import { deleteAccount } from "../src/features/accounts/server/account-service";
import { saveAccountSync } from "../src/features/banking/server/account-sync-service";
import { syncLease, withLease } from "../src/server/jobs/lease";
import { balanceOf, depot, isolatedDatabase, now, rejectsWith, security, settlementAccount, syncBooking, trade } from "./fixtures/brokerage";
import { importRow } from "./fixtures/import-rows";

function importInto(accountId: string, rows: ReturnType<typeof importRow>[], confirm = true, decisions: unknown[] = []) {
  return importMappedRows({
    import_id: "00000000-0000-4000-8000-000000000507",
    file_name: "synthetic.csv",
    rows,
    targets: [{
      source: "",
      account_id: accountId
    }],
    decisions,
    confirm
  }, now);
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

test("a row identified by its export ID stays deleted when its text changes, and a split booking is deleted with its parts", async context => {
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
  assert.equal((await db.select().from(schema.transactionSplits)).length, 0);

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

test("a trade's cash side, a synced booking, an archived account's booking and a running sync refuse deletion", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const etf = await security();

  await trade(await depot(), {
    security_id: etf,
    date: "2026-09-10",
    side: "buy",
    quantity: "10",
    price: "100.00",
    settlement: {
      account_id: cash
    }
  });
  await importInto(cash, [importRow(2, "2026-09-10", "-1000.00", "Order Synthetic World ETF"), importRow(3, "2026-09-12", "-5.00", "Synthetic Kiosk")]);
  await rejectsWith(removeTransaction((await bookingOf(db, cash, "Order Synthetic World ETF")).id), 409);

  const synced = await syncBooking(db, "1", "2026-09-10", -20_00);

  await assert.rejects(removeTransaction(synced.id), /bank would deliver it again/);

  const kiosk = await bookingOf(db, cash, "Synthetic Kiosk");

  await withLease(syncLease, "busy", () => rejectsWith(removeTransaction(kiosk.id), 409));
  await db.update(schema.accounts).set({
    archived_at: "2026-10-01T00:00:00Z"
  }).where(eq(schema.accounts.id, cash));
  await rejectsWith(removeTransaction(kiosk.id), 409);
  assert.equal((await db.select().from(schema.deletedImportRows)).length, 0);
});

test("on a bank-linked account deleted history returns to the opening balance, and a later row leaves the balance", async context => {
  const db = await isolatedDatabase(context);

  await syncBooking(db, "bank-1", "2026-09-10", -20_00);
  const balance = await balanceOf("checking") ?? 0;

  await importInto("checking", [importRow(2, "2026-08-01", "-300.00", "Old rent"), importRow(3, "2026-08-15", "50.00", "Old refund"), importRow(4, "2026-09-12", "-7.00", "Later kiosk")]);
  assert.equal(await balanceOf("checking"), balance - 7_00);

  await removeTransaction((await bookingOf(db, "checking", "Old rent")).id);
  assert.equal(await balanceOf("checking"), balance - 7_00);
  const opening = await db.select().from(schema.transactions).where(eq(schema.transactions.type, "opening_balance")).get();

  assert.equal(opening?.date, "2026-08-14");

  await removeTransaction((await bookingOf(db, "checking", "Later kiosk")).id);
  assert.equal(await balanceOf("checking"), balance);
});

test("deleting a file booking reverses what it did to the opening balance, whatever history the bank delivers afterwards", async context => {
  const db = await isolatedDatabase(context);

  await syncBooking(db, "bank-1", "2026-09-10", -20_00);
  const balance = await balanceOf("checking") ?? 0;

  await importInto("checking", [importRow(2, "2026-08-15", "-300.00", "Old rent")]);
  await syncBooking(db, "bank-2", "2026-08-10", -15_00);
  assert.equal(await balanceOf("checking"), balance);

  // The opening balance has moved before August 10 by now, so this row adds to the balance and leaves with it.
  await importInto("checking", [importRow(3, "2026-08-20", "-40.00", "Old gas")]);
  assert.equal(await balanceOf("checking"), balance - 40_00);

  await removeTransaction((await bookingOf(db, "checking", "Old rent")).id);
  assert.equal(await balanceOf("checking"), balance - 40_00);
  await removeTransaction((await bookingOf(db, "checking", "Old gas")).id);
  assert.equal(await balanceOf("checking"), balance);
});

test("after deletion the opening balance follows the first booked balance, not an earlier available one", async context => {
  const db = await isolatedDatabase(context);

  for (const [type, date] of [["ITAV", "2026-09-10"], ["CLBD", "2026-09-30"]]) {
    await saveAccountSync({
      startedAt: `${date}T08:00:00.000Z`
    }, "checking", "EUR", [{
      balance_type: type,
      balance_amount: {
        amount: "1000.00",
        currency: "EUR"
      },
      reference_date: date
    }], [], []);

    if (type === "ITAV") {
      await importInto("checking", [importRow(2, "2026-09-15", "-300.00", "Old rent"), importRow(3, "2026-09-20", "-5.00", "Old kiosk")]);
    }
  }

  assert.equal(await balanceOf("checking"), 1000_00);
  await removeTransaction((await bookingOf(db, "checking", "Old rent")).id);
  await removeTransaction((await bookingOf(db, "checking", "Old kiosk")).id);
  assert.equal(await balanceOf("checking"), 1000_00);

  const opening = await db.select().from(schema.transactions).where(eq(schema.transactions.type, "opening_balance")).get();

  assert.equal(opening?.date, "2026-09-30");
});

test("deleting the account forgets its deleted rows", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();

  await importInto(account, [importRow(2, "2026-09-10", "-4.50", "Synthetic Cafe")]);
  await removeTransaction((await bookingOf(db, account, "Synthetic Cafe")).id);
  assert.equal((await db.select().from(schema.deletedImportRows)).length, 1);
  await deleteAccount(account, {
    name: "Synthetic settlement"
  });
  assert.equal((await db.select().from(schema.deletedImportRows)).length, 0);
});
