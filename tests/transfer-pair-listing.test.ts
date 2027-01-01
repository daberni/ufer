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
  await db.insert(schema.accounts).values([{
    id: "checking",
    name: "Synthetic checking",
    kind: "checking",
    provider: "manual"
  }, {
    id: "savings",
    name: "Synthetic savings",
    kind: "savings",
    provider: "manual"
  }, {
    id: "wallet",
    name: "Synthetic dollar wallet",
    kind: "checking",
    provider: "manual",
    currency: "USD"
  }]);

  const booking = (id: string, account: string, amount: number, currency: string, counterparty: string, type: "expense" | "transfer", transfer: string | null = null): typeof schema.transactions.$inferInsert => ({
    id,
    account_id: account,
    provider_reference: `manual:${id}`,
    date: "2026-10-05",
    amount_minor: amount,
    currency,
    counterparty,
    type,
    transfer_id: transfer
  });

  await db.insert(schema.transactions).values([
    booking("savings-out", "checking", -10000, "EUR", "Monthly savings", "transfer", "pair-savings"),
    booking("savings-in", "savings", 10000, "EUR", "Synthetic checking deposit", "transfer", "pair-savings"),
    booking("wallet-out", "checking", -5000, "EUR", "Dollar top-up", "transfer", "pair-wallet"),
    booking("wallet-in", "wallet", 5400, "USD", "Dollar top-up", "transfer", "pair-wallet"),
    booking("untracked", "checking", -2000, "EUR", "Untracked broker", "transfer"),
    booking("groceries", "checking", -300, "EUR", "Synthetic market", "expense")
  ]);
}

function page(filters: Record<string, string>) {
  return readTransactionPage(transactionListRequest({
    range: "2026-Q4",
    currency: "EUR",
    page: 1,
    ...filters
  }), null);
}

test("a list spanning accounts shows each linked transfer pair once, by its outgoing leg, and counts it once", async context => {
  await seed(context);

  const all = await page({});

  assert.deepEqual(all.transactions.map(transaction => transaction.id).sort(), ["groceries", "savings-out", "untracked", "wallet-out"]);
  assert.equal(all.transactionCount, 4);
  assert.deepEqual(all.transactions.filter(transaction => transaction.listed_as_pair).map(transaction => transaction.id).sort(), ["savings-out", "wallet-out"]);

  const wallet = all.transactions.find(transaction => transaction.id === "wallet-out");

  assert.deepEqual(wallet?.counterpart && {
    account_name: wallet.counterpart.account_name,
    amount_minor: wallet.counterpart.amount_minor,
    currency: wallet.counterpart.currency
  }, {
    account_name: "Synthetic dollar wallet",
    amount_minor: 5400,
    currency: "USD"
  });
  assert.equal(all.transactions.find(transaction => transaction.id === "untracked")?.counterpart, null);

  const transfers = await page({
    type: "transfer"
  });

  assert.equal(transfers.transactionCount, 3);
});

test("the pair is found when only its incoming leg matches the search", async context => {
  await seed(context);

  const found = await page({
    search: "deposit"
  });

  assert.deepEqual(found.transactions.map(transaction => transaction.id), ["savings-out"]);
  assert.equal(found.transactionCount, 1);
});

test("an account's own list shows that account's leg of each pair", async context => {
  await seed(context);

  const savings = await page({
    account: "savings"
  });

  assert.deepEqual(savings.transactions.map(transaction => [transaction.id, transaction.amount_minor, transaction.listed_as_pair]), [["savings-in", 10000, false]]);

  const checking = await page({
    account: "checking"
  });

  assert.equal(checking.transactionCount, 4);
});
