import assert from "node:assert/strict";
import { test } from "node:test";
import type { Client } from "@libsql/client";
import { applyThrough, databaseBefore } from "./fixtures/changesets";

const changeset = "0025_trade_settlement_references";

async function rows(client: Client, sql: string) {
  return (await client.execute(sql)).rows.map(row => ({
    ...row
  }));
}

const bookingsQuery = "SELECT * FROM transactions ORDER BY id";

test("changeset 0025 renames only the references of cash bookings trades created and changes nothing else", async context => {
  const client = await databaseBefore(context, changeset);
  const booking = "INSERT INTO transactions(id,account_id,provider_reference,date,amount_minor,currency,counterparty,type,type_source) VALUES";
  const trade = "INSERT INTO security_trades(id,account_id,security_id,date,side,sequence,quantity_micros,price_micros,gross_minor,fee_minor,tax_minor,settlement_transaction_id) VALUES";

  await client.batch([
    "INSERT INTO accounts(id,name,kind) VALUES('cash','Synthetic cash','checking')",
    "INSERT INTO accounts(id,name,kind) VALUES('depot','Synthetic depot','brokerage')",
    "INSERT INTO securities(id,name,isin,currency) VALUES('etf','Synthetic ETF','XS0000000009','EUR')",
    `${booking}('created','cash','manual:created','2026-09-10',-10000,'EUR','Synthetic depot','buy','manual')`,
    `${booking}('linked','cash','bank:order','2026-09-11',-20000,'EUR','Synthetic bank','buy','manual')`,
    `${booking}('typed','cash','manual:typed','2026-09-12',-3000,'EUR','Synthetic shop','expense','manual')`,
    `${booking}('counterpart','cash','transfer:other','2026-09-13',5000,'EUR','Synthetic savings','transfer','manual')`,
    `${trade}('trade-created','depot','etf','2026-09-10','buy',1,1000000,100000000,10000,0,0,'created')`,
    `${trade}('trade-linked','depot','etf','2026-09-11','buy',2,2000000,100000000,20000,0,0,'linked')`
  ], "write");

  const before = await rows(client, bookingsQuery);

  await applyThrough(client, changeset);

  assert.deepEqual(await rows(client, bookingsQuery), before.map(row => row.id === "created" ? {
    ...row,
    provider_reference: "trade:trade-created"
  } : row));
});
