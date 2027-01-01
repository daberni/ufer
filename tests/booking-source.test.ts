import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { initializeDatabase } from "../src/server/database/migrations";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { readTransactionPage } from "../src/features/transactions/server/transaction-list-query";
import { transactionListRequest } from "../src/features/transactions/server/transaction-list-request";

async function seed(context: TestContext) {
  const client = createClient({
    url: ":memory:"
  });
  const globals = globalThis as unknown as {
    budgetDb?: Promise<Database>
  };
  const previousDatabase = globals.budgetDb;

  context.after(() => {
    globals.budgetDb = previousDatabase;
    client.close();
  });

  await initializeDatabase(client);

  const db = drizzle(client, {
    schema
  });

  globals.budgetDb = Promise.resolve(db);

  // A former bank account keeps its bookings as a manual account; a bank-linked account can also receive a file import.
  await db.insert(schema.accounts).values([{
    id: "former-bank",
    name: "Synthetic former bank",
    kind: "checking",
    provider: "manual"
  }, {
    id: "linked",
    name: "Synthetic linked",
    kind: "checking",
    provider: "enable_banking"
  }]);

  const booking = (id: string, account: string, reference: string): typeof schema.transactions.$inferInsert => ({
    id,
    account_id: account,
    provider_reference: reference,
    date: "2026-11-10",
    amount_minor: -100,
    currency: "EUR",
    counterparty: id,
    type: "expense"
  });

  await db.insert(schema.transactions).values([
    booking("synced-earlier", "former-bank", "bank-entry-1"),
    booking("imported-to-linked", "linked", "csv:m:abc"),
    booking("legacy-import", "linked", "csv:legacy-1"),
    booking("entered", "former-bank", "manual:1"),
    booking("counterpart", "former-bank", "transfer:entered"),
    booking("settlement", "former-bank", "trade:1")
  ]);
}

test("a booking's source follows its persisted reference, not its account's current provider", async context => {
  await seed(context);

  const page = await readTransactionPage(transactionListRequest({
    period: "2026-11",
    currency: "EUR"
  }), null);
  const sources = Object.fromEntries(page.transactions.map(transaction => [transaction.id, transaction.source]));

  assert.deepEqual(sources, {
    "synced-earlier": "bank",
    "imported-to-linked": "file",
    "legacy-import": "file",
    entered: "entered",
    counterpart: "counterpart",
    settlement: "settlement"
  });
});
