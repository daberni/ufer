import assert from "node:assert/strict";
import { test } from "node:test";
import { applyThrough, databaseBefore } from "./fixtures/changesets";

const changeset = "0026_deleted_import_rows";

test("changeset 0026 marks the file bookings a bank-linked opening balance was reduced by and changes no amount or date", async context => {
  const client = await databaseBefore(context, changeset);

  function booking(id: string, account: string, reference: string, date: string, arrived: string, {
    type = "expense",
    suppressed = null
  }: {
    type?: string;
    suppressed?: string | null;
  } = {}) {
    return {
      sql: "INSERT INTO transactions(id,account_id,provider_reference,date,amount_minor,currency,type,created_at,suppressed_at) VALUES(?,?,?,?,-100,'EUR',?,?,?)",
      args: [id, account, reference, date, type, arrived, suppressed]
    };
  }

  await client.batch([
    "INSERT INTO accounts(id,name,kind,provider) VALUES('bank','Synthetic bank','checking','enable_banking')",
    "INSERT INTO accounts(id,name,kind,provider) VALUES('second-bank','Synthetic second bank','checking','enable_banking')",
    "INSERT INTO accounts(id,name,kind,provider) VALUES('connected','Synthetic connected','checking','enable_banking')",
    "INSERT INTO accounts(id,name,kind,provider) VALUES('empty','Synthetic empty','checking','enable_banking')",
    "INSERT INTO accounts(id,name,kind,provider) VALUES('available-first','Synthetic available','checking','enable_banking')",
    "INSERT INTO accounts(id,name,kind,provider) VALUES('upgraded','Synthetic upgraded','checking','enable_banking')",
    "INSERT INTO accounts(id,name,kind,provider) VALUES('manual','Synthetic cash','checking','manual')",
    "INSERT INTO balance_snapshots(id,account_id,observed_at,amount_minor,source) VALUES('first','bank','2026-09-10',100000,'sync')",
    // Imported while the account was still manual, so the opening balance was booked around it.
    booking("before-connection", "bank", "csv:m:0", "2026-09-05", "2026-09-01T08:00:00.000Z"),
    booking("synced", "bank", "bank:1", "2026-09-04", "2026-09-10T08:00:00.000Z"),
    booking("opening", "bank", "manual:opening", "2026-08-09", "2026-09-10T08:00:01.000Z", {
      type: "opening_balance"
    }),
    booking("absorbed", "bank", "csv:m:1", "2026-08-15", "2026-09-11T08:00:00.000Z"),
    // One import saves its rows in several statements and moves the opening balance once, after the last.
    booking("absorbed-next-statement", "bank", "csv:m:6", "2026-08-16", "2026-09-11T08:00:00.400Z"),
    booking("excluded-by-import", "bank", "csv:m:2", "2026-08-15", "2026-09-11T08:00:00.000Z", {
      suppressed: "2026-09-11T08:00:00.000Z"
    }),
    booking("synced-older", "bank", "bank:2", "2026-08-10", "2026-09-12T08:00:00.000Z"),
    booking("added", "bank", "csv:m:3", "2026-08-20", "2026-09-13T08:00:00.000Z"),
    booking("later", "bank", "csv:m:4", "2026-09-12", "2026-09-13T08:00:00.000Z"),
    // Excluded before the connection, so the opening balance was booked without regard to it until the next sync moved it.
    booking("excluded-earlier", "second-bank", "csv:m:7", "2026-08-01", "2026-09-01T08:00:00.000Z", {
      suppressed: "2026-09-01T09:00:00.000Z"
    }),
    booking("visible-earlier", "second-bank", "csv:m:10", "2026-08-20", "2026-09-01T08:00:00.000Z"),
    booking("second-synced", "second-bank", "bank:3", "2026-09-10", "2026-09-10T08:00:00.000Z"),
    booking("second-opening", "second-bank", "manual:second", "2026-07-31", "2026-09-10T08:00:01.000Z", {
      type: "opening_balance"
    }),
    booking("absorbed-beside-excluded", "second-bank", "csv:m:8", "2026-08-15", "2026-09-11T08:00:00.000Z"),
    // The opening balance was booked in front of the visible booking, so this newer row added to the balance.
    booking("added-after-visible", "second-bank", "csv:m:11", "2026-08-25", "2026-09-11T08:00:00.400Z"),
    "INSERT INTO sync_runs(id,started_at,status) VALUES('failed','2026-09-11T07:00:00.000Z','FAILED')",
    // Imported with a stated start balance and connected later: that balance stayed as it was, so neither row reduced it.
    booking("before-start-balance", "connected", "csv:m:12", "2026-08-15", "2026-09-01T08:00:00.000Z"),
    booking("start-balance", "connected", "manual:start", "2026-08-10", "2026-09-01T08:00:01.000Z", {
      type: "opening_balance"
    }),
    booking("imported-while-manual", "connected", "csv:m:13", "2026-08-05", "2026-09-02T08:00:00.000Z"),
    booking("first-synced", "connected", "bank:4", "2026-09-10", "2026-09-10T08:00:00.000Z"),
    "INSERT INTO sync_runs(id,started_at,status) VALUES('first','2026-09-10T08:00:00.000Z','SUCCESS')",
    booking("absorbed-after-connection", "connected", "csv:m:14", "2026-08-01", "2026-09-13T08:00:00.000Z"),
    "INSERT INTO sync_runs(id,started_at,status) VALUES('next','2026-09-12T08:00:00.000Z','SUCCESS')",
    booking("added-after-sync", "second-bank", "csv:m:9", "2026-08-10", "2026-09-13T08:00:00.000Z"),
    // The first sync reported a balance without bookings, and a later one inserted the first.
    "INSERT INTO sync_runs(id,started_at,finished_at,status) VALUES('without-bookings','2026-09-10T07:00:00.000Z','2026-09-10T07:00:05.000Z','SUCCESS')",
    "INSERT INTO sync_runs(id,started_at,finished_at,status) VALUES('with-booking','2026-09-12T09:00:00.000Z','2026-09-12T09:00:05.000Z','SUCCESS')",
    booking("empty-opening", "empty", "manual:empty", "2026-09-10", "2026-09-10T07:00:02.000Z", {
      type: "opening_balance"
    }),
    booking("absorbed-before-first-booking", "empty", "csv:m:15", "2026-08-15", "2026-09-11T08:00:00.000Z"),
    booking("first-on-empty", "empty", "bank:5", "2026-09-12", "2026-09-12T09:00:00.000Z"),
    // An available balance books no opening balance, so the first booked one did, around the row imported in between.
    "INSERT INTO balance_snapshots(id,account_id,observed_at,amount_minor,source,bank_balance_type) VALUES('available','available-first','2026-09-10',100000,'sync','ITAV')",
    "INSERT INTO balance_snapshots(id,account_id,observed_at,amount_minor,source,bank_balance_type) VALUES('booked','available-first','2026-09-30',100000,'sync','CLBD')",
    "INSERT INTO sync_runs(id,started_at,finished_at,status) VALUES('booked','2026-09-30T08:00:00.000Z','2026-09-30T08:00:05.000Z','SUCCESS')",
    booking("before-booked-balance", "available-first", "csv:m:16", "2026-09-15", "2026-09-15T08:00:00.000Z"),
    booking("booked-opening", "available-first", "manual:booked", "2026-09-14", "2026-09-30T08:00:02.000Z", {
      type: "opening_balance"
    }),
    // Changeset 0017 booked opening balances around every stored booking, also those newer than the first reported balance.
    "INSERT INTO balance_snapshots(id,account_id,observed_at,amount_minor,source,bank_balance_type) VALUES('upgraded','upgraded','2026-09-10',100000,'sync','CLBD')",
    booking("upgraded-synced", "upgraded", "bank:6", "2026-09-10", "2026-09-10T08:00:00.000Z"),
    booking("before-upgrade", "upgraded", "csv:m:17", "2026-09-12", "2026-09-13T08:00:00.000Z"),
    booking("upgrade-opening", "upgraded", "manual:upgrade", "2026-09-09", "2026-09-20T08:00:00.000Z", {
      type: "opening_balance"
    }),
    booking("after-upgrade", "upgraded", "csv:m:18", "2026-09-14", "2026-09-21T08:00:00.000Z"),
    booking("manual-opening", "manual", "manual:cash", "2026-09-01", "2026-09-01T08:00:00.000Z", {
      type: "opening_balance"
    }),
    booking("on-manual", "manual", "csv:m:5", "2026-08-01", "2026-09-02T08:00:00.000Z")
  ], "write");

  const query = "SELECT id,date,amount_minor,provider_reference,type,suppressed_at FROM transactions ORDER BY id";
  const before = (await client.execute(query)).rows;

  await applyThrough(client, changeset);

  assert.deepEqual((await client.execute(query)).rows, before);
  const marked = await client.execute("SELECT id FROM transactions WHERE in_opening_balance=1 ORDER BY id");

  assert.deepEqual(marked.rows.map(row => row.id), ["absorbed", "absorbed-after-connection", "absorbed-before-first-booking", "absorbed-beside-excluded", "absorbed-next-statement", "before-booked-balance", "before-connection", "before-upgrade", "visible-earlier"]);
});
