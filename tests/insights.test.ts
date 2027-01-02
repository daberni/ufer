import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createClient } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { Temporal } from "temporal-polyfill";
import { initializeDatabase } from "../src/server/database/migrations";
import * as schema from "../src/server/database/schema";
import type { Database } from "../src/server/database/connection";
import { readInsights, readNetWorthChange } from "../src/features/insights/server/insights-query";
import { insightsFilters } from "../src/features/insights/server/insights-filters";
import { filterInsights } from "../src/features/insights/category-filter";
import { compareCategories } from "../src/features/insights/category-comparison";
import { HttpError } from "../src/lib/errors";
import { changeInterval, comparisonSpans, parseRange, precedingRanges, serializeRange, shiftRange, spanToJson } from "../src/lib/period-range";

// 2026-11-25 midday in the product time zone.
const now = Temporal.Instant.from("2026-11-25T11:00:00Z");
const today = Temporal.PlainDate.from("2026-11-25");

function range(value: string) {
  const parsed = parseRange(value);

  assert.ok(parsed, value);

  return parsed;
}

test("ranges round-trip through their URL form and reject other forms", () => {
  for (const value of ["2026-11", "2026-Q4", "2026", "2026-01-05..2026-03-04"]) {
    assert.equal(serializeRange(range(value)), value);
  }

  assert.deepEqual(spanToJson(range("2026-Q1")), {
    start: "2026-01-01",
    end: "2026-03-31"
  });

  for (const value of ["2026-13", "2026-Q5", "26", "2026-02-30..2026-03-01", "2026-01-01", "2000-01-01..2026-01-01"]) {
    assert.equal(parseRange(value), null, value);
  }
});

test("a custom range steps by its own length and columns precede the selected range", () => {
  const custom = range("2026-01-05..2026-01-14");

  assert.equal(serializeRange(shiftRange(custom, -1)), "2025-12-26..2026-01-04");
  assert.deepEqual(precedingRanges(range("2026-Q1"), 3).map(serializeRange), ["2025-Q3", "2025-Q4", "2026-Q1"]);
  assert.deepEqual(precedingRanges(range("2026-03"), 2).map(serializeRange), ["2026-02", "2026-03"]);
});

test("a running range compares with the same number of days of the previous interval", () => {
  const month = comparisonSpans(range("2026-11"), today);

  assert.equal(month.partial, true);
  assert.deepEqual(spanToJson(month.current), {
    start: "2026-11-01",
    end: "2026-11-25"
  });
  assert.deepEqual(spanToJson(month.previous), {
    start: "2026-10-01",
    end: "2026-10-25"
  });

  // Q4 to date is 56 days, so Q3 contributes its first 56 days.
  const quarter = comparisonSpans(range("2026-Q4"), today);

  assert.deepEqual(spanToJson(quarter.previous), {
    start: "2026-07-01",
    end: "2026-08-25"
  });

  // The last day of a long month never reaches past the end of a shorter previous month.
  const march = comparisonSpans(range("2026-03"), Temporal.PlainDate.from("2026-03-31"));

  assert.deepEqual(spanToJson(march.previous), {
    start: "2026-02-01",
    end: "2026-02-28"
  });

  const finished = comparisonSpans(range("2026-10"), today);

  assert.equal(finished.partial, false);
  assert.deepEqual(spanToJson(finished.previous), {
    start: "2026-09-01",
    end: "2026-09-30"
  });
});

test("switching the interval keeps the range's point in time", () => {
  assert.equal(serializeRange(changeInterval(range("2026-11"), "quarter", today)), "2026-Q4");
  assert.equal(serializeRange(changeInterval(range("2026"), "month", today)), "2026-11");
  assert.equal(serializeRange(changeInterval(range("2025"), "quarter", today)), "2025-Q4");
  assert.equal(serializeRange(changeInterval(range("2026-Q2"), "custom", today)), "2026-04-01..2026-06-30");
});

/** The insights request for a range in euros, narrowed to an account when given. */
function filters(value: string, accountId: string | null = null) {
  return {
    range: range(value),
    currency: "EUR",
    accountId
  };
}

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
  await db.insert(schema.accounts).values({
    id: "checking",
    name: "Synthetic checking",
    kind: "checking",
    provider: "manual"
  });
  await db.insert(schema.categories).values({
    id: "synthetic-rent",
    name: "Synthetic rent",
    color: "#7d6fa8"
  }).onConflictDoNothing();

  let count = 0;
  const booking = (date: string, amount: number, type: "income" | "expense" | "transfer" | "opening_balance", category: string | null = null): typeof schema.transactions.$inferInsert => {
    count += 1;

    return {
      id: `booking-${count}`,
      account_id: "checking",
      provider_reference: `manual:${count}`,
      date,
      amount_minor: amount,
      currency: "EUR",
      counterparty: `Example ${count}`,
      type,
      category_id: category
    };
  };

  await db.insert(schema.transactions).values([
    booking("2026-01-01", 100000, "opening_balance"),
    // Q3: two salaries and groceries, one of them after the 56 days Q4 has run.
    booking("2026-07-10", 300000, "income"),
    booking("2026-08-20", -20000, "expense", "groceries"),
    booking("2026-09-10", -15000, "expense", "groceries"),
    // October: the 26th lies beyond the 25 days November has run.
    booking("2026-10-05", 300000, "income"),
    booking("2026-10-20", -40000, "expense", "groceries"),
    booking("2026-10-26", -90000, "expense", "synthetic-rent"),
    // November so far; a transfer never counts.
    booking("2026-11-05", 310000, "income"),
    booking("2026-11-10", -50000, "expense", "groceries"),
    booking("2026-11-11", -70000, "transfer")
  ]);

  return db;
}

test("insights read one column per interval and compare a running month with the same days of the previous month", async context => {
  await seed(context);

  const insights = await readInsights(filters("2026-11"), now);
  const october = insights.columns.at(-2);
  const november = insights.columns.at(-1);

  assert.equal(insights.columns.length, 12);
  assert.equal(insights.columns[0].start, "2025-12-01");
  assert.deepEqual([october?.start, october?.end, october?.income, october?.expenses], ["2026-10-01", "2026-10-31", 300000, 130000]);
  assert.deepEqual([november?.income, november?.expenses], [310000, 50000]);
  assert.equal(insights.comparison.partial, true);
  // October's rent on the 26th is outside the first 25 days.
  assert.deepEqual([insights.comparison.previous.income, insights.comparison.previous.expenses], [300000, 40000]);
  assert.deepEqual(insights.comparison.previous.expenseBreakdown.map(row => [row.categoryId, row.amount]), [["groceries", 40000]]);
  assert.deepEqual([insights.comparison.current.income, insights.comparison.current.expenses], [310000, 50000]);
});

test("quarter columns group whole quarters and the running quarter compares with the first days of the previous one", async context => {
  await seed(context);

  const insights = await readInsights(filters("2026-Q4"), now);
  const q3 = insights.columns.at(-2);

  assert.deepEqual([q3?.start, q3?.end, q3?.income, q3?.expenses], ["2026-07-01", "2026-09-30", 300000, 35000]);
  assert.deepEqual([insights.comparison.previous.income, insights.comparison.previous.expenses], [300000, 20000]);
  assert.deepEqual([insights.columns.at(-1)?.income, insights.columns.at(-1)?.expenses], [610000, 180000]);
});

test("net-worth change covers the compared spans and is unknown for a range that has not started", async context => {
  await seed(context);

  const month = await readNetWorthChange(filters("2026-11"), now);

  // November so far: salary minus groceries minus the transfer out of the account.
  assert.equal(month.current, 310000 - 50000 - 70000);
  assert.equal(month.previous, 300000 - 40000);

  const future = await readNetWorthChange(filters("2027-01"), now);

  assert.equal(future.current, null);
  assert.equal(future.previous, null);
});

test("the account breakdown sums each account's counted lines and compares them with the previous span", async context => {
  const db = await seed(context);

  await db.insert(schema.accounts).values({
    id: "card",
    name: "Synthetic card",
    kind: "credit_card",
    provider: "manual"
  });
  await db.insert(schema.transactions).values([
    // October's card spending lies within November's first 25 days; November has none, so the card drops to nothing.
    {
      id: "card-1",
      account_id: "card",
      provider_reference: "manual:card-1",
      date: "2026-10-12",
      amount_minor: -8000,
      currency: "EUR",
      counterparty: "Example card",
      type: "expense",
      category_id: "groceries"
    },
    // A transfer onto the card never counts.
    {
      id: "card-2",
      account_id: "card",
      provider_reference: "manual:card-2",
      date: "2026-11-11",
      amount_minor: 70000,
      currency: "EUR",
      counterparty: "Example card",
      type: "transfer"
    }
  ]);

  const insights = await readInsights(filters("2026-11"), now);
  const october = insights.columns.at(-2);
  const {
    current,
    previous
  } = insights.comparison;
  const rows = (items: {
    categoryId: string | null;
    name: string;
    amount: number
  }[] | undefined) => items?.map(row => [row.categoryId, row.name, row.amount]);

  assert.deepEqual(rows(october?.expensesByAccount), [["checking", "Synthetic checking", 130000], ["card", "Synthetic card", 8000]]);
  assert.deepEqual(rows(october?.incomeByAccount), [["checking", "Synthetic checking", 300000]]);
  assert.deepEqual(rows(previous.expensesByAccount), [["checking", "Synthetic checking", 40000], ["card", "Synthetic card", 8000]]);
  assert.deepEqual(rows(current.expensesByAccount), [["checking", "Synthetic checking", 50000]]);

  // Account rows add up to the same counted totals as the category rows.
  for (const flows of [...insights.columns, current, previous]) {
    const sum = (items: {
      amount: number
    }[]) => items.reduce((total, item) => total + item.amount, 0);

    assert.equal(sum(flows.expensesByAccount), flows.expenses);
    assert.equal(sum(flows.incomeByAccount), flows.income);
  }

  const {
    groups,
    changes
  } = compareCategories(current.expensesByAccount, previous.expensesByAccount);

  assert.deepEqual(groups.map(group => [group.key, group.amount, changes?.get(group.key)]), [["checking", 50000, 10000], ["card", 0, -8000]]);
});

/** Adds a joint account beside the checking account, with a split booking, a refund, a hidden booking and transfers between the two. */
async function seedJointAccount(context: TestContext) {
  const db = await seed(context);

  await db.insert(schema.accounts).values({
    id: "joint",
    name: "Synthetic joint",
    kind: "checking",
    provider: "manual"
  });

  const booking = (id: string, date: string, amount: number, type: "income" | "expense" | "transfer", category: string | null = null, hidden = false): typeof schema.transactions.$inferInsert => ({
    id,
    account_id: "joint",
    provider_reference: `manual:${id}`,
    date,
    amount_minor: amount,
    currency: "EUR",
    counterparty: `Example ${id}`,
    type,
    category_id: category,
    suppressed_at: hidden ? "2026-11-12T00:00:00Z" : null
  });

  await db.insert(schema.transactions).values([
    booking("joint-october", "2026-10-15", -12000, "expense", "groceries"),
    // Beyond the 25 days November has run, so only October's column counts it.
    booking("joint-late", "2026-10-28", -7000, "expense", "groceries"),
    booking("joint-transfer-in", "2026-11-11", 70000, "transfer"),
    booking("joint-split", "2026-11-12", -30000, "expense"),
    booking("joint-refund", "2026-11-13", 1000, "expense", "groceries"),
    booking("joint-interest", "2026-11-14", 500, "income"),
    booking("joint-hidden", "2026-11-15", -99000, "expense", "groceries", true)
  ]);
  await db.insert(schema.transactionSplits).values([{
    id: "joint-split-groceries",
    transaction_id: "joint-split",
    position: 0,
    amount_minor: -18000,
    category_id: "groceries"
  }, {
    id: "joint-split-rent",
    transaction_id: "joint-split",
    position: 1,
    amount_minor: -12000,
    category_id: "synthetic-rent"
  }]);

  return db;
}

test("an account narrows every flow, with its split parts and the comparison, and leaves transfers out", async context => {
  await seedJointAccount(context);

  const insights = await readInsights(filters("2026-11", "joint"), now);
  const {
    current,
    previous
  } = insights.comparison;
  const rows = (items: {
    categoryId: string | null;
    amount: number
  }[]) => items.map(row => [row.categoryId, row.amount]);

  assert.deepEqual(insights.columns.slice(-3).map(column => [column.income, column.expenses]), [[0, 0], [0, 19000], [500, 29000]]);
  assert.deepEqual([current.income, current.expenses], [500, 29000]);
  // The refund reduces the split's grocery part; the transfer and the hidden booking never count.
  assert.deepEqual(rows(current.expenseBreakdown), [["groceries", 17000], ["synthetic-rent", 12000]]);
  assert.deepEqual([previous.income, previous.expenses], [0, 12000]);
  assert.deepEqual(rows(previous.expenseBreakdown), [["groceries", 12000]]);
  assert.deepEqual(rows(current.expensesByAccount), [["joint", 29000]]);

  const groceries = filterInsights(insights, "groceries");

  assert.deepEqual([groceries.comparison.current.expenses, groceries.comparison.previous.expenses], [17000, 12000]);
});

test("the accounts' figures add up to the figures without an account", async context => {
  await seedJointAccount(context);

  const [all, checking, joint] = await Promise.all([null, "checking", "joint"].map(account => readInsights(filters("2026-Q4", account), now)));
  const spans = (insights: typeof all) => [...insights.columns, insights.comparison.current, insights.comparison.previous];

  spans(all).forEach((span, index) => {
    assert.equal(spans(checking)[index].income + spans(joint)[index].income, span.income);
    assert.equal(spans(checking)[index].expenses + spans(joint)[index].expenses, span.expenses);
  });
});

test("an account's balance change counts its transfers, which cancel out across accounts", async context => {
  await seedJointAccount(context);

  const joint = await readNetWorthChange(filters("2026-11", "joint"), now);
  const checking = await readNetWorthChange(filters("2026-11", "checking"), now);
  const all = await readNetWorthChange(filters("2026-11"), now);

  assert.equal(joint.current, 70000 - 30000 + 1000 + 500);
  assert.equal(joint.previous, -12000);
  assert.equal(checking.current, 310000 - 50000 - 70000);
  assert.equal(all.current, Number(joint.current) + Number(checking.current));
});

test("an archived account keeps its figures and an unknown account is rejected", async context => {
  const db = await seedJointAccount(context);
  const notFound = (error: unknown) => error instanceof HttpError && error.status === 404;

  await db.update(schema.accounts).set({
    archived_at: "2026-11-20T00:00:00Z"
  }).where(eq(schema.accounts.id, "joint"));

  const archived = await readInsights(insightsFilters(new URLSearchParams("range=2026-11&account=joint")), now);

  assert.equal(archived.comparison.current.expenses, 29000);
  await assert.rejects(readInsights(filters("2026-11", "missing"), now), notFound);
  await assert.rejects(readNetWorthChange(filters("2026-11", "missing"), now), notFound);
  assert.equal(insightsFilters(new URLSearchParams("range=2026-11&account=")).accountId, null);
});
