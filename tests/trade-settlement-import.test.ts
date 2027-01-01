import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { importMappedRows } from "../src/features/imports/server/mapped-import-service";
import { removeTrade } from "../src/features/securities/server/security-service";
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
  assert.ok((await cashBookings(db, cash)).every(booking => booking.provider_reference.startsWith("manual:")));
});

test("two created settlements of the same amount on the row's date are possible duplicates and stay untouched", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();

  await buy(account, cash, etf, "2026-09-10");
  await buy(account, cash, etf, "2026-09-10");
  const result = await importCash(cash, [row(2, "2026-09-10", "-11080.00", "Ausführung ORDER Kauf")]);

  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.possibleDuplicates, [2]);
  assert.ok((await cashBookings(db, cash)).every(booking => booking.provider_reference.startsWith("manual:")));
});
