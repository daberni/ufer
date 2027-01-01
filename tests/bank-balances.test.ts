import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createClient, type Client } from "@libsql/client";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { Temporal } from "temporal-polyfill";
import type { Database } from "../src/server/database/connection";
import { initializeDatabase, migrateDatabase } from "../src/server/database/migrations";
import * as schema from "../src/server/database/schema";
import type { ReportedBalance } from "../src/features/accounts/types";
import { listAccounts, readBalanceHistory, readNetWorth } from "../src/features/accounts/server/account-queries";
import { reconcileBankBalance } from "../src/features/accounts/server/account-service";
import { saveAccountSync } from "../src/features/banking/server/account-sync-service";
import { readCashFlow } from "../src/features/reports/server/cash-flow-query";
import { monthPeriod } from "../src/lib/period";
import { HttpError } from "../src/lib/errors";
import { editManualTransaction, hideTransaction, updateTransactionDetails } from "../src/features/transactions/server/transaction-service";
import { acquireLease, releaseLease } from "../src/server/jobs/lease-repository";
import { syncLease } from "../src/server/jobs/lease";
import { importMappedRows } from "../src/features/imports/server/mapped-import-service";

type Globals = {
  budgetDb?: Promise<Database>
};

function useDatabase(context: TestContext, client: Client) {
  const globals = globalThis as unknown as Globals;
  const previousDatabase = globals.budgetDb;
  const db = drizzle(client, {
    schema
  });

  context.after(() => {
    globals.budgetDb = previousDatabase;
    client.close();
  });
  globals.budgetDb = Promise.resolve(db);

  return db;
}

async function freshDatabase(context: TestContext) {
  const client = createClient({
    url: ":memory:"
  });

  await initializeDatabase(client);
  const db = useDatabase(context, client);

  await db.insert(schema.accounts).values({
    id: "checking",
    name: "Synthetic checking",
    kind: "checking",
    provider: "enable_banking"
  });

  return db;
}

type Booking = {
  reference: string;
  date: string;
  amount: number;
};

/** One sync delivery: the balance the bank reports and the booked transactions it returns. */
async function sync(balance: {
  amount: string;
  date: string;
  type?: string;
}, bookings: Booking[]) {
  await saveAccountSync({
    startedAt: `${balance.date}T08:00:00.000Z`
  }, "checking", "EUR", [{
    balance_type: balance.type ?? "CLBD",
    balance_amount: {
      amount: balance.amount,
      currency: "EUR"
    },
    reference_date: balance.date
  }], bookings.map(booking => ({
    reference: booking.reference,
    date: booking.date,
    amount: booking.amount,
    currency: "EUR",
    counterparty: "Example counterparty",
    description: `Synthetic ${booking.reference}`
  })), []);
}

async function checking() {
  const account = (await listAccounts()).find(item => item.id === "checking");

  assert.ok(account);

  return account;
}

async function openingBalances(db: Database) {
  return db.select({
    date: schema.transactions.date,
    amount: schema.transactions.amount_minor
  }).from(schema.transactions).where(and(eq(schema.transactions.account_id, "checking"), eq(schema.transactions.type, "opening_balance")));
}

const firstBookings: Booking[] = [{
  reference: "bank:rent",
  date: "2026-09-10",
  amount: -5000
}, {
  reference: "bank:refund",
  date: "2026-09-20",
  amount: 2000
}];

test("the first sync books an opening balance so the calculated balance equals the reported balance", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);

  assert.deepEqual(await openingBalances(db), [{
    date: "2026-09-09",
    amount: 103000
  }]);

  const account = await checking();

  assert.equal(account.balance_minor, 100000);
  assert.equal(account.balance_date, "2026-09-20");
  assert.equal(account.reported_balance_minor, 100000);
  assert.equal(account.reported_balance_date, "2026-09-30");
  assert.equal(account.reported_difference_minor, 0);
  assert.equal((await readNetWorth("EUR")).netWorth, 100000);

  const history = (await readBalanceHistory("checking")).balances;
  const onDate = (date: string) => history.find(point => point.date === date)?.amount_minor;

  assert.equal(history[0].date, "2026-09-08");
  assert.equal(onDate("2026-09-08"), 0);
  assert.equal(onDate("2026-09-09"), 103000);
  assert.equal(onDate("2026-09-15"), 98000);
  assert.equal(onDate("2026-09-30"), 100000);
  assert.equal(history.at(-1)?.amount_minor, 100000);
  // Opening balances never count as income.
  assert.equal((await readCashFlow(monthPeriod(Temporal.PlainYearMonth.from("2026-09")), "EUR")).income, 2000);
});

test("later syncs keep the opening balance, and older bookings move it back without changing the balance", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);
  await sync({
    amount: "1000.00",
    date: "2026-10-01"
  }, firstBookings);

  assert.deepEqual(await openingBalances(db), [{
    date: "2026-09-09",
    amount: 103000
  }]);

  // A wider window returns an older booking that the opening balance already covered.
  await sync({
    amount: "1000.00",
    date: "2026-10-02"
  }, [{
    reference: "bank:older",
    date: "2026-09-01",
    amount: -10000
  }, ...firstBookings]);

  assert.deepEqual(await openingBalances(db), [{
    date: "2026-08-31",
    amount: 113000
  }]);

  const account = await checking();

  assert.equal(account.balance_minor, 100000);
  assert.equal(account.reported_difference_minor, 0);
});

test("a difference to the reported booked balance is shown and an adjustment on its date resolves it", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);
  await sync({
    amount: "990.00",
    date: "2026-10-05"
  }, firstBookings);

  const mismatched = await checking();

  assert.equal(mismatched.balance_minor, 100000);
  assert.equal(mismatched.reported_balance_minor, 99000);
  assert.equal(mismatched.reported_difference_minor, -1000);

  await reconcileBankBalance("checking");

  const adjustments = await db.select({
    date: schema.transactions.date,
    amount: schema.transactions.amount_minor
  }).from(schema.transactions).where(eq(schema.transactions.type, "adjustment"));

  assert.deepEqual(adjustments, [{
    date: "2026-10-05",
    amount: -1000
  }]);

  const reconciled = await checking();

  assert.equal(reconciled.balance_minor, 99000);
  assert.equal(reconciled.reported_difference_minor, 0);
});

test("the balance history compares each reported booked balance with the calculated balance and marks where a difference starts", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);
  await sync({
    amount: "1000.00",
    date: "2026-10-02"
  }, firstBookings);
  await sync({
    amount: "990.00",
    date: "2026-10-05"
  }, firstBookings);
  await sync({
    amount: "3000.00",
    date: "2026-10-06",
    type: "CLAV"
  }, firstBookings);
  await sync({
    amount: "970.00",
    date: "2026-10-07"
  }, [...firstBookings, {
    reference: "bank:groceries",
    date: "2026-10-07",
    amount: -2000
  }]);

  const summarized = (report: ReportedBalance) => [report.date, report.amount_minor, report.calculated_minor, report.difference_minor, report.difference_started];

  // The available balance is left out; the difference starts on 5 October and persists through a later matching booking.
  assert.deepEqual((await readBalanceHistory("checking")).reported.map(summarized), [
    ["2026-09-30", 100000, 100000, 0, false],
    ["2026-10-02", 100000, 100000, 0, false],
    ["2026-10-05", 99000, 100000, -1000, true],
    ["2026-10-07", 97000, 98000, -1000, false]
  ]);

  await db.insert(schema.accounts).values({
    id: "cash",
    name: "Synthetic cash",
    kind: "checking",
    provider: "manual"
  });

  assert.deepEqual((await readBalanceHistory("cash")).reported, []);
});

test("a historical report only absorbs bookings the bank dates within a few days after it", async context => {
  await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);
  await sync({
    amount: "960.00",
    date: "2026-10-03"
  }, [...firstBookings, {
    reference: "bank:weekend-card-payment",
    date: "2026-10-05",
    amount: -5000
  }]);
  await sync({
    amount: "960.00",
    date: "2026-10-12"
  }, [...firstBookings, {
    reference: "bank:weekend-card-payment",
    date: "2026-10-05",
    amount: -5000
  }, {
    reference: "bank:late-refund",
    date: "2026-10-09",
    amount: 1000
  }]);
  // A Friday balance already contains a card payment the bank dates on Tuesday after a Monday public holiday.
  const withHolidayPayment = [...firstBookings, {
    reference: "bank:weekend-card-payment",
    date: "2026-10-05",
    amount: -5000
  }, {
    reference: "bank:late-refund",
    date: "2026-10-09",
    amount: 1000
  }, {
    reference: "bank:holiday-card-payment",
    date: "2026-10-20",
    amount: -3000
  }];

  await sync({
    amount: "930.00",
    date: "2026-10-16"
  }, withHolidayPayment);
  await sync({
    amount: "930.00",
    date: "2026-10-23"
  }, withHolidayPayment);

  const differences = (await readBalanceHistory("checking")).reported.map(report => [report.date, report.difference_minor, report.difference_started]);

  // The 3 October report of 960 equals the balance only after the 9 October refund, which lies beyond the booking-date delay, so the difference remains.
  assert.deepEqual(differences, [
    ["2026-09-30", 0, false],
    ["2026-10-03", -4000, true],
    ["2026-10-12", 0, false],
    ["2026-10-16", 0, false],
    ["2026-10-23", 0, false]
  ]);
});

test("an available balance is never compared with the bookings and cannot be reconciled", async context => {
  await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);
  // Available balances include credit lines and pending items.
  await sync({
    amount: "3000.00",
    date: "2026-10-05",
    type: "CLAV"
  }, firstBookings);

  const account = await checking();

  assert.equal(account.balance_minor, 100000);
  assert.equal(account.reported_balance_minor, 300000);
  assert.equal(account.reported_difference_minor, null);
  await assert.rejects(reconcileBankBalance("checking"), (error: unknown) => error instanceof HttpError && error.status === 409);
});

test("a redelivered booking whose date moves before the opening balance moves it without being absorbed again", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);
  // The bank corrects the rent's booking date to before the opening balance; the ledger total does not change.
  await sync({
    amount: "1000.00",
    date: "2026-10-01"
  }, [{
    ...firstBookings[0],
    date: "2026-09-01"
  }, firstBookings[1]]);

  assert.deepEqual(await openingBalances(db), [{
    date: "2026-08-31",
    amount: 103000
  }]);
  assert.equal((await checking()).balance_minor, 100000);
  assert.equal((await checking()).reported_difference_minor, 0);
});

test("a bank-linked account's opening balance and adjustments are edited as entries, never hidden or retyped", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);

  const opening = await db.select().from(schema.transactions).where(eq(schema.transactions.type, "opening_balance")).get();

  assert.ok(opening);
  await assert.rejects(hideTransaction(opening.id, true), /entered in Ufer/);
  await assert.rejects(updateTransactionDetails(opening.id, {
    type: "income"
  }), /keep their type/);

  const rent = await db.select().from(schema.transactions).where(eq(schema.transactions.provider_reference, "bank:rent")).get();

  assert.ok(rent);
  await assert.rejects(updateTransactionDetails(rent.id, {
    type: "adjustment"
  }), /keep their type/);

  // A running sync may move the opening balance, so an edit waits for it.
  await acquireLease(syncLease, "synthetic-sync");
  await assert.rejects(editManualTransaction(opening.id, {
    date: "2026-09-09",
    amount: "1040.00",
    counterparty: "",
    description: "",
    type: "opening_balance"
  }, Temporal.Instant.from("2026-10-01T12:00:00Z")), /sync is running/);
  await releaseLease(syncLease, "synthetic-sync");

  await editManualTransaction(opening.id, {
    date: "2026-09-09",
    amount: "1040.00",
    counterparty: "",
    description: "Corrected opening balance",
    type: "opening_balance"
  }, Temporal.Instant.from("2026-10-01T12:00:00Z"));

  const account = await checking();

  assert.equal(account.balance_minor, 101000);
  assert.equal(account.reported_difference_minor, -1000);
});

test("a booked previous closing balance is preferred over an available balance", async context => {
  const db = await freshDatabase(context);

  await saveAccountSync({
    startedAt: "2026-09-30T08:00:00.000Z"
  }, "checking", "EUR", [{
    balance_type: "CLAV",
    balance_amount: {
      amount: "3000.00",
      currency: "EUR"
    },
    reference_date: "2026-09-30"
  }, {
    balance_type: "PRCD",
    balance_amount: {
      amount: "1000.00",
      currency: "EUR"
    },
    reference_date: "2026-09-29"
  }], firstBookings.map(booking => ({
    reference: booking.reference,
    date: booking.date,
    amount: booking.amount,
    currency: "EUR",
    counterparty: "Example counterparty",
    description: `Synthetic ${booking.reference}`
  })), []);

  assert.deepEqual(await openingBalances(db), [{
    date: "2026-09-09",
    amount: 103000
  }]);
  assert.equal((await checking()).reported_difference_minor, 0);
});

test("an available balance on the first sync books no opening balance until a booked balance arrives", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "3000.00",
    date: "2026-09-30",
    type: "CLAV"
  }, firstBookings);

  assert.deepEqual(await openingBalances(db), []);
  assert.equal((await checking()).balance_minor, -3000);

  await sync({
    amount: "1000.00",
    date: "2026-10-01"
  }, firstBookings);

  assert.deepEqual(await openingBalances(db), [{
    date: "2026-09-09",
    amount: 103000
  }]);
  assert.equal((await checking()).balance_minor, 100000);
});

test("history imported from a file before the opening balance extends the history without changing the balance", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-09-30"
  }, firstBookings);
  await importMappedRows({
    import_id: "00000000-0000-4000-8000-000000000183",
    file_name: "synthetic.csv",
    rows: [{
      line: 2,
      date: "2026-08-15",
      amount: "-30.00",
      currency: "EUR",
      payee: "Older history",
      description: "",
      category: null,
      source: "",
      occurrence: 0,
      id: null,
      transfer: false,
      parts: null,
      tags: null
    }],
    targets: [{
      source: "",
      account_id: "checking"
    }],
    confirm: true
  }, Temporal.Instant.from("2026-10-01T12:00:00Z"));

  assert.deepEqual(await openingBalances(db), [{
    date: "2026-08-14",
    amount: 106000
  }]);

  const account = await checking();

  assert.equal(account.balance_minor, 100000);
  assert.equal(account.reported_difference_minor, 0);
});

async function databaseBefore0017(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "ufer-before-bank-balances-"));
  const journal = JSON.parse(readFileSync("drizzle/sqlite/meta/_journal.json", "utf8"));
  const previousEntries = journal.entries.slice(0, journal.entries.findIndex((entry: {
    tag: string
  }) => entry.tag === "0017_bank_account_balances_from_transactions"));
  const client = createClient({
    url: ":memory:"
  });

  context.after(() => {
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

test("the bank balance upgrade keeps every current balance and net worth and books one opening balance per bank account", async context => {
  const client = await databaseBefore0017(context);

  await client.batch([
    "INSERT INTO requisitions(id,bank_name,bank_country,status,session_cipher,valid_until) VALUES('linked','Example bank','AT','LINKED','synthetic-ciphertext','2099-01-01')",
    "INSERT INTO accounts(id,name,institution,kind,provider,provider_uid,requisition_id,balance_minor,balance_date) VALUES('checking','Synthetic checking','Example bank','checking','enable_banking','synthetic-1','linked',100000,'2026-09-30')",
    "INSERT INTO accounts(id,name,institution,kind,provider,provider_uid,requisition_id,balance_minor,balance_date) VALUES('card','Synthetic card','Example bank','credit_card','enable_banking','synthetic-2','linked',-25000,'2026-09-28')",
    "INSERT INTO accounts(id,name,institution,kind,provider,provider_uid,requisition_id) VALUES('pending','Synthetic pending','Example bank','savings','enable_banking','synthetic-3','linked')",
    "INSERT INTO accounts(id,name,institution,kind) VALUES('cash','Synthetic cash','Example institution','savings')",
    // Reported balances disagree with the bookings on 2026-09-15; that history is deliberately not booked.
    "INSERT INTO balance_snapshots(id,account_id,observed_at,amount_minor,bank_balance_type,source) VALUES('s1','checking','2026-09-05',90000,'CLBD','sync')",
    "INSERT INTO balance_snapshots(id,account_id,observed_at,amount_minor,bank_balance_type,source) VALUES('s2','checking','2026-09-15',85000,'CLBD','sync')",
    "INSERT INTO balance_snapshots(id,account_id,observed_at,amount_minor,bank_balance_type,source) VALUES('s3','checking','2026-09-30',100000,'CLBD','sync')",
    "INSERT INTO transactions(id,account_id,provider_reference,booking_date,amount_minor,currency,type) VALUES('salary','checking','bank:1','2026-09-01',300000,'EUR','income')",
    "INSERT INTO transactions(id,account_id,provider_reference,booking_date,amount_minor,currency,type) VALUES('rent','checking','bank:2','2026-09-10',-90000,'EUR','expense')",
    "INSERT INTO transactions(id,account_id,provider_reference,booking_date,amount_minor,currency,type,suppressed_at) VALUES('hidden','checking','bank:3','2026-09-12',-7000,'EUR','expense','2026-09-13T00:00:00.000Z')",
    "INSERT INTO transactions(id,account_id,provider_reference,booking_date,amount_minor,currency,type) VALUES('card-spend','card','bank:4','2026-09-20',-5000,'EUR','expense')",
    "INSERT INTO transactions(id,account_id,provider_reference,booking_date,amount_minor,currency,type) VALUES('cash-open','cash','manual:cash-open','2026-09-01',4000,'EUR','opening_balance')"
  ], "write");

  const balancesBefore = (await client.execute("SELECT id,COALESCE(balance_minor,(SELECT SUM(t.amount_minor) FROM transactions t WHERE t.account_id=accounts.id AND t.suppressed_at IS NULL)) AS balance FROM accounts ORDER BY id")).rows.map(row => [row.id, row.balance]);
  const transactionsBefore = (await client.execute("SELECT * FROM transactions ORDER BY id")).rows;

  await migrateDatabase(client);
  const db = useDatabase(context, client);
  const accountsAfter = await listAccounts();

  assert.deepEqual(accountsAfter.map(account => [account.id, account.balance_minor]).sort(), balancesBefore.sort());
  assert.equal((await readNetWorth("EUR")).netWorth, balancesBefore.reduce((total, [, balance]) => total + Number(balance ?? 0), 0));
  // Later changesets add columns and changeset 0018 renames booking_date to date, so only the columns that existed before the upgrade are compared, under their old names.
  const columnsBefore = Object.keys(transactionsBefore[0]).map(column => column === "booking_date" ? "date AS booking_date" : column).join(",");

  assert.deepEqual((await client.execute(`SELECT ${columnsBefore} FROM transactions WHERE type<>'opening_balance' OR account_id='cash' ORDER BY id`)).rows, transactionsBefore);

  const openings = await client.execute("SELECT account_id,date,amount_minor,provider_reference='manual:' || id AS entered FROM transactions WHERE type='opening_balance' AND account_id<>'cash' ORDER BY account_id");

  assert.deepEqual(openings.rows.map(row => [row.account_id, row.date, row.amount_minor, row.entered]), [
    ["card", "2026-09-19", -20000, 1],
    ["checking", "2026-08-31", -110000, 1]
  ]);
  assert.equal((await client.execute("SELECT COUNT(*) AS count FROM accounts WHERE balance_minor IS NOT NULL OR balance_date IS NOT NULL")).rows[0].count, 0);
  assert.deepEqual((await client.execute("SELECT account_id,observed_at,amount_minor FROM balance_snapshots ORDER BY account_id,observed_at")).rows.map(row => [row.account_id, row.observed_at, row.amount_minor]), [
    ["card", "2026-09-28", -25000],
    ["checking", "2026-09-05", 90000],
    ["checking", "2026-09-15", 85000],
    ["checking", "2026-09-30", 100000]
  ]);

  const checkingAfter = accountsAfter.find(account => account.id === "checking");

  assert.equal(checkingAfter?.reported_difference_minor, 0);
  assert.equal(accountsAfter.find(account => account.id === "pending")?.balance_minor, null);
  assert.equal((await readCashFlow(monthPeriod(Temporal.PlainYearMonth.from("2026-09")), "EUR")).income, 300000);

  const history = (await readBalanceHistory("checking")).balances;

  assert.equal(history.find(point => point.date === "2026-09-30")?.amount_minor, 100000);

  // A sync after the upgrade keeps the migrated opening balance.
  await saveAccountSync({
    startedAt: "2026-10-01T08:00:00.000Z"
  }, "checking", "EUR", [{
    balance_type: "CLBD",
    balance_amount: {
      amount: "1000.00",
      currency: "EUR"
    },
    reference_date: "2026-10-01"
  }], [], []);

  const openingsAfterSync = await db.select().from(schema.transactions).where(and(eq(schema.transactions.account_id, "checking"), eq(schema.transactions.type, "opening_balance")));

  assert.equal(openingsAfterSync.length, 1);
  assert.equal((await listAccounts()).find(account => account.id === "checking")?.reported_difference_minor, 0);
});

test("a booking dated after the bank balance date does not create a difference", async context => {
  await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-11-20"
  }, firstBookings);
  await sync({
    amount: "950.00",
    date: "2026-11-21"
  }, [...firstBookings, {
    reference: "bank:groceries",
    date: "2026-11-21",
    amount: -5000
  }, {
    reference: "bank:scheduled-transfer",
    date: "2026-11-23",
    amount: -5000
  }]);

  const account = await checking();

  assert.equal(account.balance_minor, 90000);
  assert.equal(account.reported_balance_minor, 95000);
  assert.equal(account.reported_balance_date, "2026-11-21");
  assert.equal(account.reported_difference_minor, 0);
});

test("a bank balance that already contains a booking dated after it shows no difference and books no adjustment", async context => {
  const db = await freshDatabase(context);

  await sync({
    amount: "1000.00",
    date: "2026-11-20"
  }, firstBookings);
  // A Saturday balance that already contains a card payment the bank dates on the next business day.
  await sync({
    amount: "950.00",
    date: "2026-11-21"
  }, [...firstBookings, {
    reference: "bank:weekend-card-payment",
    date: "2026-11-23",
    amount: -5000
  }]);

  const account = await checking();

  assert.equal(account.balance_minor, 95000);
  assert.equal(account.reported_difference_minor, 0);

  await reconcileBankBalance("checking");

  assert.deepEqual(await db.select().from(schema.transactions).where(eq(schema.transactions.type, "adjustment")), []);
});
