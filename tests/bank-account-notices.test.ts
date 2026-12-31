import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { initializeDatabase, migrateDatabase } from "../src/server/database/migrations";
import { normalizeTransactions } from "../src/features/banking/server/bank-data";
import { saveAccountSync } from "../src/features/banking/server/account-sync-service";
import type { BankTransaction } from "../src/features/banking/server/enable-banking-client";

const changeset = "0024_remove_bank_account_notices";

const balances = [{
  balance_type: "CLBD",
  balance_amount: {
    amount: "500.00",
    currency: "EUR"
  },
  reference_date: "2026-11-12"
}];

const payment: BankTransaction = {
  entry_reference: "payment",
  status: "BOOK",
  booking_date: "2026-11-10",
  transaction_amount: {
    amount: "12.50",
    currency: "EUR"
  },
  credit_debit_indicator: "DBIT",
  creditor: {
    name: "Synthetic shop"
  },
  remittance_information: ["Purchase"]
};

const notice: BankTransaction = {
  entry_reference: "notice",
  status: "BOOK",
  booking_date: "2026-11-11",
  transaction_amount: {
    amount: "0.00",
    currency: "EUR"
  },
  credit_debit_indicator: "CRDT",
  remittance_information: ["Thank you for banking with us, we will cha"]
};

function useDatabase(context: TestContext, client: Client) {
  const globals = globalThis as unknown as {
    budgetDb?: Promise<Database>;
  };
  const previousDb = globals.budgetDb;

  context.after(() => {
    globals.budgetDb = previousDb;
    client.close();
  });
  globals.budgetDb = Promise.resolve(drizzle(client, {
    schema
  }));
}

async function bookings(client: Client) {
  return (await client.execute("SELECT provider_reference, amount_minor FROM transactions WHERE type<>'opening_balance' ORDER BY provider_reference")).rows.map(row => ({
    ...row
  }));
}

test("a bank sync skips 0.00 account notices, keeps other lines and stays without them on re-sync", async context => {
  const client = await initializeDatabase(createClient({
    url: ":memory:"
  }));

  useDatabase(context, client);
  await client.execute("INSERT INTO accounts(id,name,kind,currency) VALUES('a','Synthetic','checking','EUR')");

  const entries = normalizeTransactions([payment, notice, {
    ...notice,
    entry_reference: "debit-notice",
    credit_debit_indicator: "DBIT"
  }], new Set());

  assert.deepEqual(entries.map(entry => entry.reference), ["bank:payment"]);
  assert.equal(await saveAccountSync({
    startedAt: "2026-11-12T08:00:00.000Z"
  }, "a", "EUR", balances, entries, []), 1);
  assert.equal(await saveAccountSync({
    startedAt: "2026-11-12T09:00:00.000Z"
  }, "a", "EUR", balances, normalizeTransactions([payment, notice], new Set()), []), 0);
  assert.deepEqual(await bookings(client), [{
    provider_reference: "bank:payment",
    amount_minor: -1250
  }]);
});

test("a notice is skipped before the checks that would stop the whole sync", () => {
  assert.deepEqual(normalizeTransactions([{
    ...notice,
    entry_reference: undefined
  }], new Set()), []);
  assert.throws(() => normalizeTransactions([{
    ...notice,
    transaction_amount: {
      amount: "zero",
      currency: "EUR"
    }
  }], new Set()), /invalid amount/);
});

async function databaseBefore(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "ufer-before-account-notices-"));
  const journal = JSON.parse(readFileSync("drizzle/sqlite/meta/_journal.json", "utf8"));
  const previousEntries = journal.entries.slice(0, journal.entries.findIndex((entry: {
    tag: string
  }) => entry.tag === changeset));
  const client = createClient({
    url: ":memory:"
  });

  context.after(() => {
    client.close();
    rmSync(directory, {
      recursive: true,
      force: true
    });
  });
  mkdirSync(join(directory, "meta"));

  for (const entry of previousEntries) {
    cpSync(`drizzle/sqlite/${entry.tag}.sql`, join(directory, `${entry.tag}.sql`));
  }

  writeFileSync(join(directory, "meta/_journal.json"), JSON.stringify({
    ...journal,
    entries: previousEntries
  }));
  await migrateDatabase(client, directory);

  return client;
}

test("changeset 0024 removes imported 0.00 bank notices and keeps lines a person edited and every other booking", async context => {
  const client = await databaseBefore(context);
  const insert = "INSERT INTO transactions(id,account_id,provider_reference,date,amount_minor,currency,type";

  await client.batch([
    "INSERT INTO categories(id,name,color) VALUES('misc','Synthetic','#123456')",
    "INSERT INTO accounts(id,name,kind) VALUES('bank','Synthetic bank','checking')",
    "INSERT INTO accounts(id,name,kind) VALUES('cash','Synthetic cash','savings')",
    `${insert}) VALUES('notice','bank','bank:notice','2026-01-02',0,'EUR','income')`,
    `${insert},category_id) VALUES('ruled','bank','bank:ruled','2026-01-02',0,'EUR','income','misc')`,
    `${insert},suppressed_at) VALUES('hidden','bank','bank:hidden','2026-01-02',0,'EUR','income','2026-01-03T00:00:00Z')`,
    `${insert},category_id,category_source) VALUES('categorized','bank','bank:categorized','2026-01-02',0,'EUR','income','misc','manual')`,
    `${insert},type_source) VALUES('typed','bank','bank:typed','2026-01-02',0,'EUR','expense','manual')`,
    `${insert},description_override) VALUES('described','bank','bank:described','2026-01-02',0,'EUR','income','Kept note')`,
    `${insert},counterparty_override) VALUES('payee','bank','bank:payee','2026-01-02',0,'EUR','income','Kept payee')`,
    `${insert}) VALUES('split','bank','bank:split','2026-01-02',0,'EUR','income')`,
    "INSERT INTO transaction_splits(id,transaction_id,position,amount_minor,category_id) VALUES('part','split',0,5,'misc')",
    `${insert}) VALUES('payment','bank','bank:payment','2026-01-02',-100,'EUR','expense')`,
    `${insert}) VALUES('manual','cash','manual:zero','2026-01-02',0,'EUR','income')`,
    `${insert}) VALUES('imported','bank','import:zero','2026-01-02',0,'EUR','income')`
  ], "write");

  await migrateDatabase(client);

  const remaining = (await client.execute("SELECT id FROM transactions ORDER BY id")).rows.map(row => row.id);

  assert.deepEqual(remaining, ["categorized", "described", "imported", "manual", "payee", "payment", "split", "typed"]);
  assert.deepEqual((await client.execute("PRAGMA foreign_key_check")).rows, []);
});
