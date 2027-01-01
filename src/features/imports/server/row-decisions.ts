import { sourceChanges, type CandidateRef, type MatchedBooking, type RowDecision, type SentRowMatch, type SourceField } from "../reimport-decisions";
import { isCounterBooking, manualEntryPrefix } from "@/lib/booking-references";
import type { ExistingBooking, findDuplicates } from "./duplicate-matching";
import type { MappedEntry } from "./mapped-import-repository";

/** A booking an imported row may match, with what the review compares and an update may change. */
export type StoredBooking = ExistingBooking & {
  id: string;
  type: string;
  typeLocked: boolean;
  payeeOverride: string | null;
  descriptionOverride: string | null;
};

export type Decision = {
  action: RowDecision;
  /** The ID of the booking an update applies to. */
  booking?: string;
};

type Found = ReturnType<typeof findDuplicates<StoredBooking>>;

export type RowUpdate = {
  index: number;
  reference: string;
  changes: SourceField[];
};

/**
 * What each classified row does: new rows are inserted; a confident match updates its booking's source fields unless the person skips it or, for a content match, creates it anyway; a possible duplicate does only what the person decided and is otherwise left out as `undecided`.
 * One booking takes the update of at most one row; an update without changes writes nothing.
 */
export function planRows(entries: MappedEntry[], found: Found, decisions: ReadonlyMap<number, Decision>) {
  const inserts: number[] = [];
  const updates: RowUpdate[] = [];
  const undecided: number[] = [];
  /** Bookings a possible duplicate updates, which later batches treat as matched. */
  const adopted: Pick<StoredBooking, "reference" | "date">[] = [];
  const claimed = new Set<string>();
  const deleted = new Set(found.deleted);
  /** Bookings a confident match found but a stale decision rejected; they are not reported as matched. */
  const released = new Set<string>();
  const update = (index: number, booking: StoredBooking) => {
    if (claimed.has(booking.reference)) {
      return false;
    }

    claimed.add(booking.reference);
    const changes = updatableChanges(booking, entries[index]);

    if (changes.length > 0) {
      updates.push({
        index,
        reference: booking.reference,
        changes
      });
    }

    return true;
  };

  // Confident matches claim their bookings before possible duplicates, so a possible duplicate never takes a booking from a confident match, whatever the row order.
  const order = entries.map((_entry, index) => index).toSorted((left, right) => Number(!found.duplicates.has(left)) - Number(!found.duplicates.has(right)));

  order.forEach(index => {
    // No decision brings back a row whose booking a person deleted.
    if (deleted.has(index)) {
      return;
    }

    const decision = decisions.get(index);
    const reason = found.duplicates.get(index);
    const booking = found.matches.get(index);

    if (reason && booking) {
      const action = decision?.action ?? "update";

      if (action === "create" && reason === "existing_booking") {
        inserts.push(index);
      } else if (action === "update" && decision?.booking !== undefined && decision.booking !== booking.id) {
        // The person chose another booking at the check; never update a different one, and leave this one free for other rows and batches.
        undecided.push(index);
        released.add(booking.reference);
      } else if (action === "update") {
        update(index, booking);
      }

      return;
    }

    const candidates = found.candidatesOf.get(index);

    if (!candidates) {
      // A row decided at the check whose booking changed meanwhile never turns an update into a new booking.
      if (decision?.action === "update") {
        undecided.push(index);
      } else if (decision?.action !== "skip") {
        inserts.push(index);
      }

      return;
    }

    if (decision?.action === "create") {
      inserts.push(index);

      return;
    }

    if (decision?.action === "skip") {
      return;
    }

    const chosen = decision ? candidates.find(candidate => candidate.id === (decision.booking ?? candidates[0]?.id)) : undefined;

    // An update whose booking is gone or already taken by another row waits for a new decision, like a row without one.
    if (!chosen || !update(index, chosen)) {
      undecided.push(index);

      return;
    }

    adopted.push({
      reference: chosen.reference,
      date: chosen.date
    });
  });

  inserts.sort((left, right) => left - right);

  return {
    inserts,
    updates,
    undecided,
    adopted,
    released
  };
}

/** Characters of a candidate's payee or description the review shows; changes are computed on the full text, and the cap bounds the check's response when many rows share long candidates. */
export const shownTextLength = 80;

function shortened(text: string) {
  return text.length > shownTextLength ? `${text.slice(0, shownTextLength - 1)}…` : text;
}

/** The review's view of each matched or possibly duplicate row, by index, with each booking it names once. */
export function describeMatches(entries: MappedEntry[], found: Found) {
  const described = new Map<number, Omit<SentRowMatch, "line" | "accountId">>();
  const bookings: Record<string, MatchedBooking> = {};
  const candidate = (index: number, booking: StoredBooking): CandidateRef => {
    bookings[booking.id] ??= {
      id: booking.id,
      date: booking.date,
      amount: booking.amount,
      payee: shortened(booking.counterparty),
      description: shortened(booking.description),
      type: booking.type,
      payeeOverride: booking.payeeOverride === null ? null : shortened(booking.payeeOverride),
      descriptionOverride: booking.descriptionOverride === null ? null : shortened(booking.descriptionOverride)
    };

    return {
      id: booking.id,
      changes: updatableChanges(booking, entries[index])
    };
  };

  for (const [index, booking] of found.matches) {
    described.set(index, {
      description: entries[index].description,
      kind: "match",
      reason: found.duplicates.get(index) ?? null,
      candidates: [candidate(index, booking)]
    });
  }

  for (const [index, candidates] of found.candidatesOf) {
    described.set(index, {
      description: entries[index].description,
      kind: "possible",
      reason: null,
      candidates: candidates.map(booking => candidate(index, booking))
    });
  }

  return {
    described,
    bookings
  };
}

/** A booking a person entered by hand holds their own text in its source fields, so an import never rewrites it; a counter-booking Ufer created always becomes the imported booking. */
function updatableChanges(booking: StoredBooking, entry: MappedEntry): SourceField[] {
  if (booking.reference.startsWith(manualEntryPrefix)) {
    return [];
  }

  const changes = sourceChanges(booking, entry);

  return isCounterBooking(booking.reference) ? [...changes, "imported"] : changes;
}
