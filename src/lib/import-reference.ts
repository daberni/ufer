import { createHash } from "node:crypto";
import { mappedReferencePrefix } from "./booking-references";
import { normalizeText } from "./text";

// The references the mapped file import stores for its rows; changing how they derive makes earlier imports unrecognizable.

/** A stable reference from the row's content, so the same file imported again matches its earlier rows exactly. */
export function contentReference(date: string, amount: number, payee: string, description: string, occurrence: number) {
  const content = [date, amount, normalizeText(payee), normalizeText(description), occurrence].join("|");

  return `${mappedReferencePrefix}${createHash("sha256").update(content).digest("hex").slice(0, 32)}`;
}

/** A reference from the export's ID, so a reimport recognizes the row even when its content changed. References are unique per account, so equal IDs in different accounts do not collide. */
export function idReference(id: string) {
  return `${mappedReferencePrefix}${createHash("sha256").update(`id|${id}`).digest("hex").slice(0, 32)}`;
}
