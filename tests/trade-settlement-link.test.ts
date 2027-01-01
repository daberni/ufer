import assert from "node:assert/strict";
import { test } from "node:test";
import { Temporal } from "temporal-polyfill";
import { eq } from "drizzle-orm";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { importMappedRows } from "../src/features/imports/server/mapped-import-service";
import { readCashFlow } from "../src/features/reports/server/cash-flow-query";
import { removeTrade } from "../src/features/securities/server/security-service";
import { linkTradeSettlement, settlementCandidates, unlinkTradeSettlement } from "../src/features/securities/server/trade-settlement-service";
import { hideTransaction } from "../src/features/transactions/server/transaction-service";
import { ValidationError } from "../src/lib/errors";
import { monthPeriod } from "../src/lib/period";
import { balanceOf, bookingsOf, depot, isolatedDatabase, now, rejectsWith, security, settlementAccount, syncBooking, trade } from "./fixtures/brokerage";

const opening = ["2026-09-01", "opening_balance", 5000_00];

/** A cash booking a file import stored on a manual account before the trade was recorded. */
async function importedBooking(db: Database, accountId: string, date: string, amount: string) {
  await importMappedRows({
    import_id: "00000000-0000-4000-8000-000000000506",
    file_name: "synthetic.csv",
    rows: [{
      line: 2,
      date,
      amount,
      currency: "EUR",
      payee: "Order execution Synthetic World ETF",
      description: "",
      category: null,
      source: "",
      occurrence: 0,
      id: null,
      type: null,
      hidden: false,
      parts: null,
      tags: null
    }],
    targets: [{
      source: "",
      account_id: accountId
    }],
    confirm: true
  }, now);

  const booking = (await db.select().from(schema.transactions).where(eq(schema.transactions.account_id, accountId))).find(row => row.provider_reference.startsWith("csv:"));

  assert.ok(booking);

  return booking;
}

async function cashFlow() {
  const flow = await readCashFlow(monthPeriod(Temporal.PlainYearMonth.from("2026-09")), "EUR");

  return [flow.income, flow.expenses];
}

function buyOf(securityId: string, settlement: Record<string, string>) {
  return {
    security_id: securityId,
    date: "2026-09-10",
    side: "buy",
    quantity: "10",
    price: "100",
    settlement
  };
}

test("a trade is recorded from a booking imported on a manual account, which is listed and counted once", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const booking = await importedBooking(db, cash, "2026-09-11", "-1000.00");

  assert.deepEqual(await cashFlow(), [0, 1000_00]);

  await trade(account, buyOf(await security(), {
    transaction_id: booking.id
  }));

  assert.deepEqual(await bookingsOf(db, cash), [opening, ["2026-09-11", "buy", -1000_00]]);
  assert.equal(await balanceOf(cash), 4000_00);
  assert.deepEqual(await cashFlow(), [0, 0]);
});

test("linking an excluded imported booking replaces a buy's own entry, and unlinking restores both", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const booking = await importedBooking(db, cash, "2026-09-11", "-1000.00");
  const { id } = await trade(account, buyOf(await security(), {
    account_id: cash
  }));

  await hideTransaction(booking.id, true, now);
  assert.equal((await bookingsOf(db, cash)).length, 3);

  const candidates = await settlementCandidates(account, new URLSearchParams({
    date: "2026-09-10",
    amount_minor: "-100000"
  }));

  assert.deepEqual(candidates.map(candidate => [candidate.id, candidate.hidden]), [[booking.id, true]]);

  await linkTradeSettlement(id, {
    transaction_id: booking.id
  });
  assert.deepEqual(await bookingsOf(db, cash), [opening, ["2026-09-11", "buy", -1000_00]]);
  assert.equal(await balanceOf(cash), 4000_00);
  assert.deepEqual(await cashFlow(), [0, 0]);

  // A linked trade keeps its booking until it is unlinked.
  await rejectsWith(linkTradeSettlement(id, {
    transaction_id: booking.id
  }), 409);

  await unlinkTradeSettlement(id);
  assert.deepEqual(await bookingsOf(db, cash), [opening, ["2026-09-10", "buy", -1000_00], ["2026-09-11", "expense", -1000_00]]);
  assert.deepEqual(await cashFlow(), [0, 1000_00]);

  // The restored entry is the trade's own again: it goes with the trade and the imported booking stays.
  await removeTrade(id);
  assert.deepEqual(await bookingsOf(db, cash), [opening, ["2026-09-11", "expense", -1000_00]]);
});

test("a sale links the incoming cash the same way", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();
  const settlement = {
    account_id: cash
  };

  await trade(account, buyOf(etf, settlement));
  const booking = await importedBooking(db, cash, "2026-09-21", "600.00");
  const { id } = await trade(account, {
    security_id: etf,
    date: "2026-09-20",
    side: "sell",
    quantity: "5",
    price: "120",
    settlement
  });

  await linkTradeSettlement(id, {
    transaction_id: booking.id
  });
  assert.deepEqual(await bookingsOf(db, cash), [opening, ["2026-09-10", "buy", -1000_00], ["2026-09-21", "sell", 600_00]]);
  assert.equal(await balanceOf(cash), 4600_00);
  assert.deepEqual(await cashFlow(), [0, 0]);

  await unlinkTradeSettlement(id);
  assert.deepEqual((await bookingsOf(db, cash)).slice(2), [["2026-09-20", "sell", 600_00], ["2026-09-21", "income", 600_00]]);
});

test("a booking that does not fit is refused and the trade keeps its own entry", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const { id } = await trade(account, buyOf(await security(), {
    account_id: cash
  }));
  const before = await bookingsOf(db, cash);
  const other = await syncBooking(db, "other-amount", "2026-09-10", -999_00);
  const late = await syncBooking(db, "late", "2026-09-25", -1000_00);
  const [start] = await db.select().from(schema.transactions).where(eq(schema.transactions.account_id, cash)).orderBy(schema.transactions.date);

  for (const booking of [other, late, start]) {
    await assert.rejects(linkTradeSettlement(id, {
      transaction_id: booking.id
    }), ValidationError);
  }

  assert.deepEqual(await bookingsOf(db, cash), before);
  await rejectsWith(unlinkTradeSettlement(id), 409);
});

test("a trade on a bank-linked account is not unlinked into an entry of its own, and an archived account refuses both", async context => {
  const db = await isolatedDatabase(context);
  const cash = await settlementAccount();
  const account = await depot();
  const etf = await security();
  const booking = await syncBooking(db, "broker-debit", "2026-09-11", -1000_00);
  const { id } = await trade(account, buyOf(etf, {
    account_id: cash
  }));

  const archived = (at: string | null) => db.update(schema.accounts).set({
    archived_at: at
  }).where(eq(schema.accounts.id, cash));

  await archived(now.toString());
  await rejectsWith(linkTradeSettlement(id, {
    transaction_id: booking.id
  }), 409);
  await archived(null);

  await linkTradeSettlement(id, {
    transaction_id: booking.id
  });
  assert.deepEqual(await bookingsOf(db, cash), [opening]);
  await rejectsWith(unlinkTradeSettlement(id), 409);
});
