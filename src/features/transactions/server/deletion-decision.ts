import { fileReferencePrefix } from "@/lib/booking-references";
import { createdCounterpart, touchesArchived } from "./transfer-rules";
import type { Subject } from "./transfer-subjects";

/**
 * Why an imported booking cannot be deleted; null when it can. Deleting may remove only file bookings on manual accounts: a bank would deliver its own again, and a bank-linked account's opening balance follows the bookings stored there, also a counterpart Ufer created before the account was connected.
 * The cash side of a trade belongs to the trade.
 */
export function deletionRefusal(subject: Subject, counterpart: Subject | undefined) {
  if (touchesArchived(subject, counterpart)) {
    return "archived_account";
  }

  if (subject.account_provider !== "manual" || !subject.provider_reference.startsWith(fileReferencePrefix)) {
    return "not_deletable";
  }

  if (counterpart && counterpart.account_provider !== "manual" && createdCounterpart(counterpart)) {
    return "not_deletable";
  }

  return subject.trade_leg ? "trade_leg" : null;
}
