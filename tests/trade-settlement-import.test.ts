import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { importMappedRows } from "../src/features/imports/server/mapped-import-service";
import { removeTrade } from "../src/features/securities/server/security-service";
import { saveAccountSync } from "../src/features/banking/server/account-sync-service";
import type { ImportRow } from "../src/features/imports/import-rows";
import { balanceOf, depot, isolatedDatabase, now, security, settlementAccount, trade } from "./fixtures/brokerage";

const importId = "00000000-0000-4000-8000-000000000509";

function row(line: number, date: string, amount: string, payee: string): ImportRow {
  return {
    line,
    date,
    amount,
    currency: "EUR",
    payee,
    description: "",
    category: null,
    source: "",
    occurrence: 0,
    id: null,
    type: null,
    hidden: false,
    parts: null,
    tags: null
  };
}

function importCash(accountId: string, rows: ImportRow[], confirm = true) {
  return importMappedRows({
    import_id: importId,
    file_name: "synthetic.csv",
    rows,
    targets: [{
      source: "",
      account_id: accountId
    }],
    confirm
  }, now);
}

async function buy(account: string, cash: string, etf: string, date: string) {
  return trade(account, {
    security_id: etf,
    date,
    side: "buy",
    quantity: "80",
    price: "138.50",
    settlement: {
      account_id: cash
    }
  });
}

function cashBookings(db: Database, accountId: string) {
  return db.select().from(schema.transactions).where(eq(schema.transactions.account_id, accountId)).orderBy(schema.transactions.date);
}

test("an imported cash booking replaces the settlement Ufer created for a trade, keeps the link and counts once; importing again changes nothing", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();
  const { id } = await buy(account, cash, etf, "2026-09-10");
  const [, created] = await cashBookings(db, cash);
  const balance = await balanceOf(cash);
  const rows = [row(2, "2026-09-10", "-11080.00", "Ausführung ORDER Kauf Synthetic World ETF")];

  assert.equal(created.provider_reference, `trade:${id}`);
  assert.equal(created.amount_minor, -11_080_00);
  assert.equal(balance, 5000_00 - 11_080_00);

  const checked = await importCash(cash, rows, false);

  assert.deepEqual(checked.duplicates.map(duplicate => [duplicate.line, duplicate.reason]), [[2, "existing_booking"]]);
  assert.deepEqual(checked.matches.map(match => match.candidates[0]?.changes), [["payee", "description", "imported"]]);
  assert.equal(checked.newRows, 0);

  const confirmed = await importCash(cash, rows);
  const bookings = await cashBookings(db, cash);
  const converted = bookings.find(booking => booking.id === created.id);
  const stored = await db.select().from(schema.securityTrades).where(eq(schema.securityTrades.id, id)).get();

  assert.equal(confirmed.newRows, 0);
  assert.equal(bookings.length, 2);
  assert.match(converted?.provider_reference ?? "", /^csv:m:/);
  assert.equal(converted?.counterparty, "Ausführung ORDER Kauf Synthetic World ETF");
  assert.equal(converted?.type, "buy");
  assert.equal(converted?.amount_minor, -11_080_00);
  assert.equal(stored?.settlement_transaction_id, created.id);
  assert.equal(await balanceOf(cash), balance);

  const again = await importCash(cash, rows);

  assert.deepEqual(again.duplicates.map(duplicate => [duplicate.line, duplicate.reason]), [[2, "already_imported"]]);
  assert.equal(again.newRows, 0);
  assert.equal((await cashBookings(db, cash)).length, 2);
  assert.equal(await balanceOf(cash), balance);

  // The booking came from the bank now, so deleting the trade unlinks it instead of deleting it.
  await removeTrade(id);
  assert.equal((await cashBookings(db, cash)).length, 2);
});

test("a settlement within the date window is replaced without matching text", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();

  await buy(account, cash, etf, "2026-09-10");
  const result = await importCash(cash, [row(2, "2026-09-12", "-11080.00", "Wertpapierabrechnung")]);

  assert.equal(result.newRows, 0);
  assert.deepEqual(result.duplicates.map(duplicate => duplicate.reason), ["existing_booking"]);
  assert.equal((await cashBookings(db, cash)).length, 2);
});

test("several created settlements of the same amount in the window are possible duplicates and stay untouched", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();

  await buy(account, cash, etf, "2026-09-10");
  await buy(account, cash, etf, "2026-09-12");
  const result = await importCash(cash, [row(2, "2026-09-11", "-11080.00", "Ausführung ORDER Kauf")]);

  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.possibleDuplicates, [2]);
  assert.equal((await cashBookings(db, cash)).filter(booking => booking.provider_reference.startsWith("trade:")).length, 2);
});

test("two created settlements of the same amount on the row's date are possible duplicates, whether or not the row names the security", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();

  await buy(account, cash, etf, "2026-09-10");
  await buy(account, cash, etf, "2026-09-10");

  for (const payee of ["Ausführung ORDER Kauf", "Synthetic World ETF purchase"]) {
    const result = await importCash(cash, [row(2, "2026-09-10", "-11080.00", payee)]);

    assert.deepEqual(result.duplicates, []);
    assert.deepEqual(result.possibleDuplicates, [2]);
  }

  assert.equal((await cashBookings(db, cash)).filter(booking => booking.provider_reference.startsWith("trade:")).length, 2);
});

/** Connects the cash account to a bank and delivers one booking of the trade's amount. */
async function syncCash(db: Database, accountId: string, startedAt: string) {
  await db.update(schema.accounts).set({
    provider: "enable_banking"
  }).where(eq(schema.accounts.id, accountId));

  return saveAccountSync({
    startedAt
  }, accountId, "EUR", [{
    balance_type: "CLBD",
    balance_amount: {
      amount: "-6080.00",
      currency: "EUR"
    },
    reference_date: "2026-09-12"
  }], [{
    reference: "bank:order",
    date: "2026-09-11",
    amount: -11_080_00,
    currency: "EUR",
    counterparty: "Synthetic bank",
    description: "Ausführung ORDER Kauf"
  }], []);
}

test("the first sync of a connected cash account takes over the settlement a trade created, and syncing again changes nothing", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();
  const { id } = await buy(account, cash, etf, "2026-09-10");
  const [, created] = await cashBookings(db, cash);
  const balance = await balanceOf(cash);

  await db.update(schema.transactions).set({
    description_override: "Kept by the person"
  }).where(eq(schema.transactions.id, created.id));

  assert.equal(await syncCash(db, cash, "2026-09-12T08:00:00.000Z"), 0);
  assert.equal(await syncCash(db, cash, "2026-09-12T09:00:00.000Z"), 0);

  const bookings = await cashBookings(db, cash);
  const adopted = bookings.find(booking => booking.id === created.id);
  const stored = await db.select().from(schema.securityTrades).where(eq(schema.securityTrades.id, id)).get();

  assert.equal(bookings.length, 2);
  assert.deepEqual([adopted?.provider_reference, adopted?.date, adopted?.type, adopted?.description, adopted?.description_override], ["bank:order", "2026-09-11", "buy", "Ausführung ORDER Kauf", "Kept by the person"]);
  assert.equal(stored?.settlement_transaction_id, created.id);
  assert.equal(await balanceOf(cash), balance);
});

test("a sync leaves several created settlements of the same amount untouched instead of guessing", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();

  await buy(account, cash, etf, "2026-09-10");
  await buy(account, cash, etf, "2026-09-10");

  assert.equal(await syncCash(db, cash, "2026-09-12T08:00:00.000Z"), 1);
  assert.equal((await cashBookings(db, cash)).filter(booking => booking.provider_reference.startsWith("trade:")).length, 2);
});
