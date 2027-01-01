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

test("an imported booking replaces the counterpart Ufer created, keeps its link and the person's intent, and importing again changes nothing", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  const [created] = await savingsBookings(db);
  const rows = [row(2, "2024-03-02", "100.00", "Dauerauftrag Sparen")];
  const checked = await importSavings(rows, false);

  assert.deepEqual(checked.duplicates.map(duplicate => [duplicate.line, duplicate.reason]), [[2, "existing_booking"]]);
  assert.equal(checked.newRows, 0);

  const confirmed = await importSavings(rows);
  const [replaced] = await savingsBookings(db);
  const [source] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, "saving-march"));

  assert.equal(confirmed.newRows, 0);
  assert.equal((await savingsBookings(db)).length, 1);
  assert.equal(replaced.id, created.id);
  assert.match(replaced.provider_reference, /^csv:m:/);
  assert.equal(replaced.date, "2024-03-02");
  assert.equal(replaced.counterparty, "Dauerauftrag Sparen");
  assert.equal(replaced.amount_minor, 10_000);
  assert.equal(replaced.transfer_id, source.transfer_id);
  // The entered leg follows the imported booking's date, as with any imported booking it is linked with.
  assert.equal(source.date, "2024-03-02");
  assert.notEqual(replaced.transfer_id, null);
  assert.equal(replaced.type, "transfer");
  assert.equal(replaced.category_id, "synthetic-category");
  assert.equal(replaced.description_override, "Kept by the person");
  assert.equal(await savingsBalance(), 10_000);
  // Later batches prune consumed bookings by date, so the replaced booking is reported with its new reference and date.
  assert.deepEqual(confirmed.matched, [{
    account_id: "synthetic-savings",
    reference: replaced.provider_reference,
    date: "2024-03-02"
  }]);

  const again = await importSavings(rows);

  assert.deepEqual(again.duplicates.map(duplicate => [duplicate.line, duplicate.reason]), [[2, "already_imported"]]);
  assert.equal(again.newRows, 0);
  assert.equal((await savingsBookings(db)).length, 1);
  assert.equal(await savingsBalance(), 10_000);
});

test("an ambiguous match leaves the created counterpart untouched and waits for the person's decision", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-one", "2024-03-01", 10_000);
  await enteredTransfer(db, "saving-two", "2024-03-03", 10_000);
  const result = await importSavings([row(2, "2024-03-02", "100.00", "Dauerauftrag Sparen")]);
  const bookings = await savingsBookings(db);

  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.possibleDuplicates, [2]);
  assert.deepEqual(bookings.map(booking => booking.provider_reference).sort(), ["transfer:saving-one", "transfer:saving-two"]);
});

test("two rows for one created counterpart are ambiguous and replace nothing", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  const result = await importSavings([row(2, "2024-03-01", "100.00", "Dauerauftrag Sparen"), row(3, "2024-03-02", "100.00", "Rueckbuchung")]);

  assert.deepEqual(result.duplicates, []);
  assert.deepEqual((await savingsBookings(db)).filter(booking => booking.provider_reference.startsWith("transfer:")).length, 1);
});

test("a manual entry the person typed in is never replaced without a decision", async context => {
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

test("replacing a counterpart never changes the entered leg on an archived account", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  await db.update(schema.accounts).set({
    archived_at: "2026-06-01T00:00:00Z"
  }).where(eq(schema.accounts.id, "synthetic-checking"));
  await importSavings([row(2, "2024-03-02", "100.00", "Dauerauftrag Sparen")]);
  const [replaced] = await savingsBookings(db);
  const [source] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, "saving-march"));

  assert.match(replaced.provider_reference, /^csv:m:/);
  assert.equal(replaced.transfer_id, source.transfer_id);
  assert.equal(source.date, "2024-03-01");
});

test("the review shows a replacement even when the row repeats the created counterpart's text and date", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  const [created] = await savingsBookings(db);
  const rows = [{
    ...row(2, created.date, "100.00", created.counterparty),
    description: created.description
  }];
  const checked = await importSavings(rows, false);

  assert.deepEqual(checked.matches.map(match => [match.line, match.candidates[0]?.changes]), [[2, ["replaces"]]]);

  const moved = await importSavings([row(2, "2024-03-04", "100.00", created.counterparty)], false);

  assert.deepEqual(moved.matches.map(match => match.candidates[0]?.changes), [["description", "date", "replaces"]]);
});


test("in a multi-account import the entered leg moves only after every account was classified", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  const result = await importMappedRows({
    import_id: importId,
    rows: [{
      ...row(2, "2024-03-04", "100.00", "Dauerauftrag Sparen"),
      source: "Savings"
    }, {
      ...row(3, "2024-03-05", "-100.00", "Savings"),
      description: "Monthly saving",
      source: "Checking"
    }],
    targets: [{
      source: "Savings",
      account_id: "synthetic-savings"
    }, {
      source: "Checking",
      account_id: "synthetic-checking"
    }],
    confirm: true
  }, now);
  const checking = await db.select().from(schema.transactions).where(eq(schema.transactions.account_id, "synthetic-checking"));

  assert.equal(result.newRows, 1);
  assert.deepEqual(checking.map(booking => booking.date).sort(), ["2024-03-04", "2024-03-05"]);
});

test("a matched entered leg that moves with a replacement is reported to later batches with its new date", async context => {
  const db = await isolatedDatabase(context);

  await enteredTransfer(db, "saving-march", "2024-03-01", 10_000);
  const result = await importMappedRows({
    import_id: importId,
    rows: [{
      ...row(2, "2024-03-01", "-100.00", "Savings"),
      description: "Monthly saving",
      source: "Checking"
    }, {
      ...row(3, "2024-03-04", "100.00", "Dauerauftrag Sparen"),
      source: "Savings"
    }],
    targets: [{
      source: "Checking",
      account_id: "synthetic-checking"
    }, {
      source: "Savings",
      account_id: "synthetic-savings"
    }],
    confirm: true
  }, now);

  assert.deepEqual(result.matched.find(booking => booking.reference === "manual:saving-march"), {
    account_id: "synthetic-checking",
    reference: "manual:saving-march",
    date: "2024-03-04"
  });
});
