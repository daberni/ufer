import { and, eq, inArray, like, not, sql } from "drizzle-orm";
import { database, type Database, type DatabaseTransaction } from "@/server/database/connection";
import { withTransaction } from "@/server/database/transaction";
import { fileImports, transactions } from "@/server/database/schema";
import { createdCounterpartPrefix } from "@/lib/booking-references";
import { returnToBankOpeningBalance } from "@/features/transactions/server/opening-balance-repository";
import type { FileImport, KeptReason, UndoneImport } from "../undo-results";
import { importedBookings, keptReason, undoable } from "./import-undo-rules";

/** The imports that still have bookings, newest first, with what undoing each deletes and keeps. */
export async function listFileImports(executor?: Database | DatabaseTransaction): Promise<FileImport[]> {
  const db = executor ?? await database();
  const rows = await db.all<{
    id: string;
    file_name: string;
    imported_at: string;
    account_name: string;
    reason: KeptReason | null;
    count: number;
  }>(sql`SELECT f.id,f.file_name,f.imported_at,a.name AS account_name,${keptReason} AS reason,COUNT(*) AS count FROM ${importedBookings} JOIN file_imports f ON f.id=b.import_id GROUP BY f.id,a.id,reason ORDER BY f.imported_at DESC,f.id,a.name`);
  const imports = new Map<string, FileImport>();

  for (const row of rows) {
    const entry = imports.get(row.id) ?? {
      id: row.id,
      file_name: row.file_name,
      imported_at: row.imported_at,
      accounts: [],
      removable: 0,
      kept: {}
    };
    const count = Number(row.count);

    if (!entry.accounts.includes(row.account_name)) {
      entry.accounts.push(row.account_name);
    }

    if (row.reason) {
      entry.kept[row.reason] = (entry.kept[row.reason] ?? 0) + count;
    } else {
      entry.removable += count;
    }

    imports.set(row.id, entry);
  }

  return [...imports.values()];
}

/**
 * Deletes the bookings an import created, except those `keptReason` protects, in one write transaction; null for an unknown import. Bookings the import only updated were not created by it and stay.
 * Deleted rows are not remembered like individually deleted ones, so the file can be imported again, for example into the right account.
 */
export async function undoImport(importId: string): Promise<UndoneImport | null> {
  return withTransaction(async tx => {
    const before = (await listFileImports(tx)).find(item => item.id === importId);

    if (!before) {
      return null;
    }

    const leaving = undoable(importId);

    await releaseCounterparts(tx, importId);

    const affected = await tx.selectDistinct({
      id: transactions.account_id
    }).from(transactions).where(leaving);

    for (const account of affected) {
      await returnToBankOpeningBalance(tx, account.id, leaving);
    }

    await tx.delete(transactions).where(leaving);

    if (Object.keys(before.kept).length === 0) {
      await tx.delete(fileImports).where(eq(fileImports.id, importId));
    }

    return {
      removed: before.removable,
      kept: before.kept
    };
  });
}

/** Ends the automatic links of the bookings about to be deleted: a counterpart a rule created goes with them; any other returns to the type it had before pairing and can be paired again. */
async function releaseCounterparts(tx: DatabaseTransaction, importId: string) {
  const leaving = undoable(importId);
  const links = tx.select({
    id: transactions.transfer_id
  }).from(transactions).where(and(leaving, sql`${transactions.transfer_id} IS NOT NULL`));
  const counterparts = and(inArray(transactions.transfer_id, links), not(leaving));

  await tx.delete(transactions).where(and(counterparts, like(transactions.provider_reference, `${createdCounterpartPrefix}%`)));
  await tx.update(transactions).set({
    transfer_id: null,
    type: sql`CASE WHEN ${transactions.type_source}='auto' AND ${transactions.type_rule_id} IS NULL AND ${transactions.transfer_detected}=0 THEN CASE WHEN ${transactions.amount_minor}>0 THEN 'income' ELSE 'expense' END ELSE ${transactions.type} END`
  }).where(counterparts);
}
