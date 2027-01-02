import type { ImportRow } from "../../src/features/imports/import-rows";

/** A mapped file row of a single-account EUR file. */
export function importRow(line: number, date: string, amount: string, payee: string, extra: Partial<ImportRow> = {}): ImportRow {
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
    tags: null,
    ...extra
  };
}
