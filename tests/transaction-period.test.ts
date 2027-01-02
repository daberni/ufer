import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { initializeDatabase } from "../src/server/database/migrations";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { readSyncRunTransactionPage } from "../src/features/banking/server/banking-queries";
import { transactionListRequest } from "../src/features/transactions/server/transaction-list-request";
import { transactionListFilters } from "../src/features/transactions/queries";
import { periodScope, rangeTransactionsHref, viewQuery, withQueryChanges } from "../src/client/app-location";
import { serializePeriod } from "../src/lib/period";
import { parseRange, rangeContaining, serializeRange } from "../src/lib/period-range";
import { today } from "../src/lib/time";

const bookingDates = {
  "before-quarter": "2026-09-30",
  "quarter-start": "2026-10-01",
  "mid-quarter": "2026-11-15",
  "quarter-end": "2026-12-31",
  "next-year": "2027-01-01"
};

async function seedBookings(context: TestContext) {
  const client = createClient({
    url: ":memory:"
  });
  const globals = globalThis as unknown as {
    budgetDb?: Promise<Database>
  };
  const previousDatabase = globals.budgetDb;
  const previousEnvironment = process.env.ENABLE_BANKING_ENVIRONMENT;

  context.after(() => {
    globals.budgetDb = previousDatabase;

    if (previousEnvironment === undefined) {
      delete process.env.ENABLE_BANKING_ENVIRONMENT;
    } else {
      process.env.ENABLE_BANKING_ENVIRONMENT = previousEnvironment;
    }

    client.close();
  });

  await initializeDatabase(client);
  const db = drizzle(client, {
    schema
  });

  globals.budgetDb = Promise.resolve(db);
  process.env.ENABLE_BANKING_ENVIRONMENT = "SANDBOX";
  await db.insert(schema.accounts).values({
    id: "checking",
    name: "Synthetic checking",
    kind: "checking"
  });
  await db.insert(schema.transactions).values(Object.entries(bookingDates).map(([id, date], index) => ({
    id,
    account_id: "checking",
    provider_reference: `synthetic-${index}`,
    date,
    amount_minor: -1000,
    currency: "EUR",
    type: "expense" as const,
    counterparty: "Synthetic shop",
    description: ""
  })));
}

// The transactions page's URL as the list requests it from the API.
async function listed(search: string) {
  const params = new URLSearchParams(search);
  const query = viewQuery("/transactions", periodScope(params), params);
  const page = await readSyncRunTransactionPage(transactionListRequest(transactionListFilters(query)));
  const ids = page.transactions.map(item => item.id).sort();

  assert.equal(page.transactionCount, ids.length);

  return ids;
}

test("the transaction list filters by the insights' intervals in its period", async context => {
  await seedBookings(context);

  assert.deepEqual(await listed("period=2026-Q4"), ["mid-quarter", "quarter-end", "quarter-start"]);
  assert.deepEqual(await listed("period=2026"), ["before-quarter", "mid-quarter", "quarter-end", "quarter-start"]);
  assert.deepEqual(await listed("period=2026-09-30..2026-10-01"), ["before-quarter", "quarter-start"]);
  assert.deepEqual(await listed("period=2026-12"), ["quarter-end"]);
  assert.deepEqual(await listed("period=all"), ["before-quarter", "mid-quarter", "next-year", "quarter-end", "quarter-start"]);
});

test("a range on the transaction list stays out of views that read only a month", () => {
  const params = new URLSearchParams("period=2026-Q4&currency=USD");
  const scope = periodScope(params);
  const transactions = viewQuery("/transactions", scope, params);
  const account = viewQuery("/accounts/checking", scope, params);

  assert.equal(serializeRange(transactions.range!), "2026-Q4");
  assert.equal(account.range, null);
  assert.equal(serializePeriod(account.period), serializePeriod(viewQuery("/", scope, params).period));
  assert.equal(viewQuery("/transactions", "period=all", new URLSearchParams()).range, null);
  assert.equal(serializeRange(viewQuery("/transactions", "", new URLSearchParams()).range!), serializeRange(rangeContaining("month", today())));
  assert.equal(serializeRange(viewQuery("/transactions", "period=2026-13", new URLSearchParams()).range!), serializeRange(rangeContaining("month", today())));
});

test("selecting a range writes it to the period, and the current month leaves the URL plain", () => {
  assert.equal(withQueryChanges("/transactions", "?period=2026-10&page=2", {
    period: parseRange("2026-01-05..2026-03-04")!,
    page: 1
  }), "/transactions?period=2026-01-05..2026-03-04");
  assert.equal(withQueryChanges("/transactions", "?period=2026-Q4", {
    period: rangeContaining("month", today())
  }), "/transactions");
});

test("the insights link to the transactions of exactly their range", () => {
  assert.equal(rangeTransactionsHref(parseRange("2026-Q3")!, "EUR", "", "food", "expense"), "/transactions?period=2026-Q3&category=food&type=expense");
  assert.equal(rangeTransactionsHref(parseRange("2026-Q3")!, "EUR", "joint", "food", "expense"), "/transactions?period=2026-Q3&account=joint&category=food&type=expense");
  assert.equal(rangeTransactionsHref(parseRange("2025-11")!, "USD", "", "", ""), "/transactions?period=2025-11&currency=USD");
});
