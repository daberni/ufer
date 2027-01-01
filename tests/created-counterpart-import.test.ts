import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Temporal } from "temporal-polyfill";
import { createClient } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import type { Database } from "../src/server/database/connection";
import { initializeDatabase } from "../src/server/database/migrations";
import * as schema from "../src/server/database/schema";
import { listAccounts } from "../src/features/accounts/server/account-queries";
import { importMappedRows } from "../src/features/imports/server/mapped-import-service";
import { saveAccountSync } from "../src/features/banking/server/account-sync-service";
import { createTransferCounterpart } from "../src/features/transactions/server/transfer-link-repository";
import type { ImportRow } from "../src/features/imports/import-rows";

const now = Temporal.Instant.from("2026-06-30T12:00:00Z");
const importId = "00000000-0000-4000-8000-000000000499";

async function isolatedDatabase(context: TestContext) {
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
  await db.insert(schema.accounts).values([{
    id: "synthetic-checking",
    name: "Checking",
    kind: "checking"
  }, {
    id: "synthetic-savings",
    name: "Savings",
    kind: "savings"
  }]);
  await db.insert(schema.categories).values({
    id: "synthetic-category",
    name: "Savings plan",
    color: "#2f855a"
  });

  return db;
}

/** A transfer entered on the checking account with the counterpart Ufer creates on the savings account, which the person categorized and described. */
async function enteredTransfer(db: Database, id: string, date: string, amount: number) {
  await db.insert(schema.transactions).values({
    id,
    account_id: "synthetic-checking",
    provider_reference: `manual:${id}`,
    date,
    amount_minor: -amount,
    currency: "EUR",
    counterparty: "Savings",
    description: "Monthly saving",
    type: "transfer",
    type_source: "manual"
  });
  await db.transaction(tx => createTransferCounterpart(tx, "synthetic-checking", `manual:${id}`, "synthetic-savings"));
  await db.update(schema.transactions).set({
    category_id: "synthetic-category",
    category_source: "manual",
    description_override: "Kept by the person"
  }).where(eq(schema.transactions.provider_reference, `transfer:${id}`));
}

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

function importSavings(rows: ImportRow[], confirm = true) {
  return importMappedRows({
    import_id: importId,
    file_name: "synthetic.csv",
    rows,
    targets: [{
      source: "",
      account_id: "synthetic-savings"
    }],
    confirm
  }, now);
}

function savingsBookings(db: Database) {
  return db.select().from(schema.transactions).where(eq(schema.transactions.account_id, "synthetic-savings"));
}

async function savingsBalance() {
  return (await listAccounts()).find(account => account.id === "synthetic-savings")?.balance_minor;
}

test("an imported row converts the counterpart Ufer created into the imported booking, keeping its link and the person's intent, and importing again changes nothing", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  const [created] = await savingsBookings(db);
  const rows = [row(2, "2024-03-02", "100.00", "Dauerauftrag Sparen")];
  const checked = await importSavings(rows, false);

  assert.deepEqual(checked.duplicates.map(duplicate => [duplicate.line, duplicate.reason]), [[2, "existing_booking"]]);
  assert.deepEqual(checked.matches.map(match => match.candidates[0]?.changes), [["payee", "description", "imported"]]);
  assert.equal(checked.newRows, 0);

  const confirmed = await importSavings(rows);
  const [converted] = await savingsBookings(db);
  const [source] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, "saving-march"));

  assert.equal(confirmed.newRows, 0);
  assert.equal((await savingsBookings(db)).length, 1);
  assert.equal(converted.id, created.id);
  assert.match(converted.provider_reference, /^csv:m:/);
  assert.equal(converted.date, "2024-03-01");
  assert.equal(converted.counterparty, "Dauerauftrag Sparen");
  assert.equal(converted.transfer_id, source.transfer_id);
  assert.notEqual(converted.transfer_id, null);
  assert.equal(converted.type, "transfer");
  assert.equal(converted.category_id, "synthetic-category");
  assert.equal(converted.description_override, "Kept by the person");
  assert.equal(await savingsBalance(), 10_000);
  // Later batches of the import see the converted booking under its new reference.
  assert.deepEqual(confirmed.matched, [{
    account_id: "synthetic-savings",
    reference: converted.provider_reference,
    date: "2024-03-01"
  }]);

  const again = await importSavings(rows);

  assert.deepEqual(again.duplicates.map(duplicate => [duplicate.line, duplicate.reason]), [[2, "already_imported"]]);
  assert.equal((await savingsBookings(db)).length, 1);
  assert.equal(await savingsBalance(), 10_000);
});

test("the review marks a conversion even when the row repeats the created counterpart's text", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  const [created] = await savingsBookings(db);
  const checked = await importSavings([{
    ...row(2, created.date, "100.00", created.counterparty),
    description: created.description
  }], false);

  assert.deepEqual(checked.matches.map(match => match.candidates[0]?.changes), [["imported"]]);
});

test("several created counterparts in the window are possible duplicates and stay untouched", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-one", "2024-03-01", 10_000);
  await enteredTransfer(db, "saving-two", "2024-03-03", 10_000);
  const result = await importSavings([row(2, "2024-03-02", "100.00", "Dauerauftrag Sparen")]);

  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.possibleDuplicates, [2]);
  assert.deepEqual((await savingsBookings(db)).map(booking => booking.provider_reference).sort(), ["transfer:saving-one", "transfer:saving-two"]);
});

test("a manual entry the person typed in is never matched without a decision", async context => {
  const db = await isolatedDatabase(context);

  await db.insert(schema.transactions).values({
    id: "typed-entry",
    account_id: "synthetic-savings",
    provider_reference: "manual:typed-entry",
    date: "2024-03-01",
    amount_minor: 10_000,
    currency: "EUR",
    counterparty: "My own text",
    description: "",
    type: "income"
  });
  const result = await importSavings([row(2, "2024-03-01", "100.00", "Dauerauftrag Sparen")]);
  const [typed] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, "typed-entry"));

  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.possibleDuplicates, [2]);
  assert.equal(typed.provider_reference, "manual:typed-entry");
  assert.equal(typed.counterparty, "My own text");
});

test("a booking whose text matches wins over a created counterpart of the same amount and date", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  await db.insert(schema.transactions).values({
    id: "imported-salary",
    account_id: "synthetic-savings",
    provider_reference: "csv:other-export",
    date: "2024-03-01",
    amount_minor: 10_000,
    currency: "EUR",
    counterparty: "Employer",
    description: "Salary",
    type: "income"
  });
  const result = await importSavings([{
    ...row(2, "2024-03-01", "100.00", "Employer"),
    description: "Salary"
  }]);
  const bookings = await savingsBookings(db);

  assert.deepEqual(result.duplicates.map(duplicate => [duplicate.line, duplicate.reason]), [[2, "existing_booking"]]);
  assert.ok(bookings.some(booking => booking.provider_reference === "transfer:saving-march"));
  assert.ok(bookings.some(booking => booking.provider_reference === "csv:other-export"));
});


/** Connects the savings account to a bank and delivers one booking of the transfer's amount. */
async function syncSavings(db: Database, startedAt: string) {
  await db.update(schema.accounts).set({
    provider: "enable_banking"
  }).where(eq(schema.accounts.id, "synthetic-savings"));

  return saveAccountSync({
    startedAt
  }, "synthetic-savings", "EUR", [{
    balance_type: "CLBD",
    balance_amount: {
      amount: "100.00",
      currency: "EUR"
    },
    reference_date: "2024-03-03"
  }], [{
    reference: "bank:saving",
    date: "2024-03-02",
    amount: 10_000,
    currency: "EUR",
    counterparty: "Dauerauftrag Sparen",
    description: ""
  }], []);
}

test("the first sync of a connected account takes over the counterpart Ufer created, keeping its link and the person's intent, and syncing again changes nothing", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  const [created] = await savingsBookings(db);

  assert.equal(await syncSavings(db, "2024-03-03T08:00:00.000Z"), 0);
  assert.equal(await syncSavings(db, "2024-03-03T09:00:00.000Z"), 0);

  const delivered = (await savingsBookings(db)).filter(booking => booking.type !== "opening_balance");
  const [source] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, "saving-march"));

  assert.equal(delivered.length, 1);
  const [adopted] = delivered;

  assert.deepEqual([adopted.id, adopted.provider_reference, adopted.date, adopted.type, adopted.counterparty], [created.id, "bank:saving", "2024-03-02", "transfer", "Dauerauftrag Sparen"]);
  assert.deepEqual([adopted.category_id, adopted.description_override], ["synthetic-category", "Kept by the person"]);
  assert.notEqual(adopted.transfer_id, null);
  assert.equal(adopted.transfer_id, source.transfer_id);
  // The side entered by hand follows the bank's date, as for every transfer linked with an imported booking.
  assert.deepEqual([source.date, source.amount_minor], ["2024-03-02", -10_000]);
  assert.equal(await savingsBalance(), 10_000);
});

test("a sync leaves several created counterparts of the same amount untouched instead of guessing", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-one", "2024-03-01", 10_000);
  await enteredTransfer(db, "saving-two", "2024-03-01", 10_000);

  assert.equal(await syncSavings(db, "2024-03-03T08:00:00.000Z"), 1);
  assert.equal((await savingsBookings(db)).filter(booking => booking.provider_reference.startsWith("transfer:")).length, 2);
});
