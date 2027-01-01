// These prefixes are persisted in transactions.provider_reference; changing them requires a data migration.

/** Counterparts created on a manual account carry the source booking's id in this reference; unlinking removes them again. */
export const createdCounterpartPrefix = "transfer:";

/** The cash booking a trade creates on a manual settlement account carries the trade's id in this reference; deleting the trade removes it again. */
export const tradeSettlementPrefix = "trade:";

/** Whether Ufer created the booking as the other side of a transfer or trade. It names that movement instead of the bank's text, and the imported booking of the same payment replaces it. */
export function isCounterBooking(reference: string) {
  return reference.startsWith(createdCounterpartPrefix) || reference.startsWith(tradeSettlementPrefix);
}

/** Bookings entered in Ufer on a manual account (manual transactions, opening balances and adjustments) carry their own id in this reference. */
export const manualEntryPrefix = "manual:";

/** The mapped CSV import derives these references from row content or an export ID; a bank delivery adopts such rows under its own reference. */
export const mappedReferencePrefix = "csv:m:";

/** Every file import's reference starts with this prefix: the mapped import's and the earlier fixed-column importer's `csv:<id>`, which no migration rewrote. */
export const fileReferencePrefix = "csv:";
