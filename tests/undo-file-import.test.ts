import assert from "node:assert/strict";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { importMappedRows } from "../src/features/imports/server/mapped-import-service";
import { readFileImports, undoFileImport } from "../src/features/imports/server/import-undo-service";
import { linkTradeSettlement } from "../src/features/securities/server/trade-settlement-service";
import { removeTransaction, updateTransactionDetails } from "../src/features/transactions/server/transaction-service";
import { createRule } from "../src/features/transactions/server/rule-application-service";
import { listAccounts } from "../src/features/accounts/server/account-queries";
import { syncLease, withLease } from "../src/server/jobs/lease";
import { balanceOf, depot, isolatedDatabase, now, rejectsWith, security, settlementAccount, syncBooking, trade } from "./fixtures/brokerage";
import { importRow } from "./fixtures/import-rows";

const firstImport = "00000000-0000-4000-8000-000000000507";

const secondImport = "00000000-0000-4000-8000-000000000508";

type Target = {
  source: string;
  account_id?: string;
  new_account?: unknown;
};

function importInto(target: string | Target[], rows: ReturnType<typeof importRow>[], importId = firstImport, confirm = true) {
  return importMappedRows({
    import_id: importId,
    file_name: "synthetic.csv",
    rows,
    targets: typeof target === "string" ? [{
      source: "",
      account_id: target
    }] : target,
    confirm
  }, now);
}

async function bookingOf(db: Database, accountId: string, payee: string) {
  const booking = await db.select().from(schema.transactions).where(and(eq(schema.transactions.account_id, accountId), eq(schema.transactions.counterparty, payee))).get();

  assert.ok(booking, `No booking of ${payee}`);

  return booking;
}

async function payees(db: Database, accountId: string) {
  const bookings = await db.select().from(schema.transactions).where(eq(schema.transactions.account_id, accountId));

  return bookings.map(booking => booking.counterparty).filter(Boolean).sort();
}

test("undoing an import removes only the bookings it created, and the file can be imported again", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();
  const before = await balanceOf(account);
  const older = importRow(2, "2026-09-01", "-10.00", "Older shop", {
    id: "older"
  });
  const rows = [
    {
      ...older,
      payee: "Older shop renamed"
    },
    importRow(3, "2026-09-10", "-4.50", "Synthetic Cafe"),
    importRow(4, "2026-09-11", "-30.00", "Synthetic Market", {
      parts: [{
        category: "Groceries",
        amount: "-20.00"
      }, {
        category: "Household",
        amount: "-10.00"
      }]
    }),
    importRow(5, "2026-09-12", "-7.00", "Deleted Kiosk")
  ];

  await importInto(account, [older], secondImport);
  await importInto(account, rows);
  await removeTransaction((await bookingOf(db, account, "Deleted Kiosk")).id);

  const listed = (await readFileImports()).find(item => item.id === firstImport);

  assert.equal(listed?.file_name, "synthetic.csv");
  assert.equal(listed?.removable, 2);
  assert.deepEqual(listed?.kept, {});

  await withLease(syncLease, "busy", () => rejectsWith(undoFileImport(firstImport), 409));
  assert.deepEqual(await undoFileImport(firstImport), {
    removed: 2,
    kept: {}
  });
  // The booking of the earlier import was only updated, so it stays.
  assert.deepEqual(await payees(db, account), ["Older shop renamed"]);
  assert.equal(await balanceOf(account), (before ?? 0) - 10_00);
  assert.equal((await db.select().from(schema.transactionSplits)).length, 0);
  assert.deepEqual((await readFileImports()).map(item => item.id), [secondImport]);
  await rejectsWith(undoFileImport(firstImport), 404);

  const again = await importInto(account, rows);

  assert.equal(again.newRows, 2);
  assert.deepEqual(again.deletedLines, [5]);
  assert.equal((await undoFileImport(firstImport)).removed, 2);
});

test("bookings a person linked or split, a trade's cash side and archived accounts are kept and reported", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();
  const other = await settlementAccount();
  const archived = await settlementAccount();

  await importInto([{
    source: "",
    account_id: account
  }, {
    source: "archived",
    account_id: archived
  }], [
    importRow(2, "2026-09-11", "-70.00", "Linked"),
    importRow(3, "2026-09-12", "-30.00", "Split", {
      parts: [{
        category: "Groceries",
        amount: "-20.00"
      }, {
        category: "Household",
        amount: "-10.00"
      }]
    }),
    importRow(4, "2026-09-13", "-5.00", "Categorized"),
    importRow(5, "2026-09-13", "-6.00", "Archived", {
      source: "archived"
    }),
    importRow(6, "2026-09-10", "-1000.00", "Order Synthetic World ETF")
  ]);
  const { id: tradeId } = await trade(await depot(), {
    security_id: await security(),
    date: "2026-09-10",
    side: "buy",
    quantity: "10",
    price: "100.00",
    settlement: {
      account_id: account
    }
  });

  await linkTradeSettlement(tradeId, {
    transaction_id: (await bookingOf(db, account, "Order Synthetic World ETF")).id
  });
  await updateTransactionDetails((await bookingOf(db, account, "Linked")).id, {
    type: "transfer",
    transfer: {
      account_id: other
    }
  });
  await updateTransactionDetails((await bookingOf(db, account, "Split")).id, {
    type: "expense",
    split: {
      parts: [{
        amount: "-15.00",
        category_id: null
      }, {
        amount: "-15.00",
        category_id: null
      }]
    }
  });
  await updateTransactionDetails((await bookingOf(db, account, "Categorized")).id, {
    type: "expense",
    counterparty: "Renamed by a person"
  });
  await db.update(schema.accounts).set({
    archived_at: "2026-10-01T00:00:00Z"
  }).where(eq(schema.accounts.id, archived));

  const otherBalance = await balanceOf(other);
  const kept = {
    linked: 1,
    split: 1,
    trade: 1,
    archived: 1
  };

  assert.deepEqual(await undoFileImport(firstImport), {
    removed: 1,
    kept
  });
  assert.deepEqual(await payees(db, account), ["Linked", "Order Synthetic World ETF", "Split"]);
  assert.equal(await balanceOf(other), otherBalance);

  // The record stays with the bookings that were kept, so it can be undone once they are released.
  const [listed] = await readFileImports();

  assert.equal(listed.removable, 0);
  assert.deepEqual(listed.kept, kept);
});

test("automatic links are released: the other side returns to its own type and a counterpart a rule created is deleted", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();
  const other = await settlementAccount();
  const cash = await settlementAccount();
  const cashBalance = await balanceOf(cash);

  await createRule({
    name: "Withdrawals",
    pattern: "CASH WITHDRAWAL",
    mode: "keyword",
    category_id: "groceries",
    transaction_type: "transfer",
    transfer_account_id: cash
  });
  await importInto(other, [importRow(2, "2026-09-10", "100.00", "From checking")], secondImport);
  await importInto(account, [importRow(2, "2026-09-10", "-100.00", "To savings", {
    type: "transfer"
  }), importRow(3, "2026-09-12", "-50.00", "Cash withdrawal")]);

  assert.ok((await bookingOf(db, other, "From checking")).transfer_id);
  assert.equal(await balanceOf(cash), (cashBalance ?? 0) + 50_00);

  assert.deepEqual(await undoFileImport(firstImport), {
    removed: 2,
    kept: {}
  });
  const released = await bookingOf(db, other, "From checking");

  assert.deepEqual([released.transfer_id, released.type, released.type_source, released.transfer_source], [null, "income", "auto", "auto"]);
  assert.equal(await balanceOf(cash), cashBalance);
});

test("bookings on bank-linked accounts are kept with unchanged balances, also a counterpart a rule created there, and so is one a sync took over", async context => {
  const db = await isolatedDatabase(context);
  const account = await settlementAccount();
  const connected = await settlementAccount();

  await syncBooking(db, "bank-1", "2026-09-10", -20_00);
  await createRule({
    name: "Withdrawals",
    pattern: "CASH WITHDRAWAL",
    mode: "keyword",
    category_id: "groceries",
    transaction_type: "transfer",
    transfer_account_id: connected
  });
  await importInto([{
    source: "",
    account_id: account
  }, {
    source: "bank",
    account_id: "checking"
  }], [
    importRow(2, "2026-08-01", "-300.00", "Old rent", {
      source: "bank"
    }),
    importRow(3, "2026-09-12", "-7.00", "Later kiosk", {
      source: "bank"
    }),
    importRow(4, "2026-09-12", "-50.00", "Cash withdrawal"),
    importRow(5, "2026-09-13", "-9.00", "Taken over"),
    importRow(6, "2026-09-14", "-4.00", "Synthetic Cafe")
  ]);
  await db.update(schema.accounts).set({
    provider: "enable_banking"
  }).where(eq(schema.accounts.id, connected));
  // Removing the connection leaves a manual account whose bookings keep the bank's references.
  await db.update(schema.transactions).set({
    provider_reference: "bank:taken-over"
  }).where(eq(schema.transactions.counterparty, "Taken over"));

  const balances = [await balanceOf("checking"), await balanceOf(connected)];
  const balance = await balanceOf(account) ?? 0;

  assert.deepEqual(await undoFileImport(firstImport), {
    removed: 1,
    kept: {
      bank: 4
    }
  });
  assert.deepEqual([await balanceOf("checking"), await balanceOf(connected)], balances);
  assert.equal(await balanceOf(account), balance + 4_00);
  assert.deepEqual(await payees(db, account), ["Cash withdrawal", "Taken over"]);
});

test("undoing an import that created its account leaves the account empty, and importing the file again books its opening balance again", async context => {
  const db = await isolatedDatabase(context);
  const target = [{
    source: "",
    new_account: {
      name: "Imported account",
      kind: "checking",
      currency: "EUR",
      opening: {
        kind: "start",
        amount: "250.00",
        date: "2026-08-31"
      }
    }
  }];
  const rows = [importRow(2, "2026-09-10", "-4.50", "Synthetic Cafe")];

  await importInto(target, rows);
  const account = (await listAccounts(now)).find(item => item.name === "Imported account");

  assert.equal(account?.balance_minor, 245_50);
  assert.deepEqual(await undoFileImport(firstImport), {
    removed: 2,
    kept: {}
  });
  // An account without bookings has no balance.
  assert.equal(await balanceOf(account?.id ?? ""), null);

  await importInto(target, rows);
  assert.equal(await balanceOf(account?.id ?? ""), 245_50);

  // A person can retype the opening balance as a transfer, which protects it like any other booking.
  const other = await settlementAccount();
  const otherBalance = await balanceOf(other) ?? 0;
  const opening = await db.select().from(schema.transactions).where(and(eq(schema.transactions.account_id, account?.id ?? ""), eq(schema.transactions.type, "opening_balance"))).get();

  await updateTransactionDetails(opening?.id ?? "", {
    type: "transfer",
    transfer: {
      account_id: other
    }
  });
  assert.equal(await balanceOf(other), otherBalance - 250_00);
  assert.deepEqual(await undoFileImport(firstImport), {
    removed: 1,
    kept: {
      linked: 1
    }
  });
  assert.equal(await balanceOf(other), otherBalance - 250_00);
});

test("a file can be imported again into the account it created when undoing kept one of its bookings", async context => {
  const db = await isolatedDatabase(context);
  const target = [{
    source: "",
    new_account: {
      name: "Imported account",
      kind: "checking",
      currency: "EUR",
      opening: {
        kind: "start",
        amount: "250.00",
        date: "2026-08-31"
      }
    }
  }];
  const rows = [importRow(2, "2026-09-10", "-4.50", "Synthetic Cafe"), importRow(3, "2026-09-11", "-30.00", "Split")];

  await importInto(target, rows);
  const account = (await listAccounts(now)).find(item => item.name === "Imported account")?.id ?? "";

  await updateTransactionDetails((await bookingOf(db, account, "Split")).id, {
    type: "expense",
    split: {
      parts: [{
        amount: "-15.00",
        category_id: null
      }, {
        amount: "-15.00",
        category_id: null
      }]
    }
  });
  assert.deepEqual(await undoFileImport(firstImport), {
    removed: 2,
    kept: {
      split: 1
    }
  });

  await importInto(target, rows);
  assert.equal(await balanceOf(account), 215_50);
});
