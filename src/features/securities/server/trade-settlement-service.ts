import { randomUUID } from "node:crypto";
import { Temporal } from "temporal-polyfill";
import { HttpError, ValidationError } from "@/lib/errors";
import { tradeSettlementPrefix } from "@/lib/booking-references";
import { syncLease, withLease } from "@/server/jobs/lease";
import { database, type DatabaseTransaction } from "@/server/database/connection";
import { archivedAccountMessage } from "@/features/transactions/server/booking-accounts";
import { quantityText } from "../quantities";
import { settlementRefusal, settlementWindowDays, type SettlementRefusal } from "../trade-decisions";
import type { TradeSide } from "../trade-sides";
import { settlementCandidatesQuery, settlementLinkInput } from "./security-schema";
import { deleteSettlementEntry, findBrokerageAccount, findSecurity, findSettlementBooking, findTrade, insertSettlementEntry, markSettlementBooking, readSettlementCandidates, releaseSettlementBooking, saveTradeSettlement, withSecurityTransaction } from "./security-repository";

const settlementLeaseMessage = "A sync is running. Change the trade after it has finished.";

export const settlementFailures: Record<SettlementRefusal, string> = {
  not_cash_booking: "Choose an ordinary booking on a cash account.",
  archived_account: archivedAccountMessage,
  currency_mismatch: "The booking must be in the security's currency.",
  amount_mismatch: "The booking's amount must equal the trade's cash amount.",
  linked: "This booking is already linked with another booking or trade.",
  split: "Remove the booking's split first.",
  outside_window: `The booking must be at most ${settlementWindowDays} days from the trade date.`
};

export function tradeDescription(side: TradeSide, quantity: string, security: string) {
  return `${side === "buy" ? "Buy" : "Sell"} ${quantity.trim()} ${security}`;
}

/** Makes an existing booking the cash side of a trade after checking inside the write transaction that it fits; returns its id. */
export async function attachSettlementBooking(tx: DatabaseTransaction, bookingId: string, trade: {
  side: TradeSide;
  date: string;
  cash_minor: number;
  currency: string;
}) {
  const booking = await findSettlementBooking(tx, bookingId);

  if (!booking) {
    throw new ValidationError("The selected booking does not exist.");
  }

  const refusal = settlementRefusal(booking, {
    amount_minor: trade.cash_minor,
    currency: trade.currency,
    daysApart: Temporal.PlainDate.from(trade.date).until(Temporal.PlainDate.from(booking.date)).days
  });

  if (refusal) {
    throw new ValidationError(settlementFailures[refusal]);
  }

  await markSettlementBooking(tx, booking.id, trade.side);

  return booking.id;
}

/** A trade with its current cash side, for changing which booking that is; refused while either account is archived. */
async function requireSettledTrade(tx: DatabaseTransaction, id: string) {
  const trade = await findTrade(tx, id);

  if (!trade) {
    throw new HttpError(404, "Trade not found.");
  }

  const brokerage = await findBrokerageAccount(tx, trade.account_id);
  const security = await findSecurity(tx, trade.security_id);
  const settlement = trade.settlement_transaction_id ? await findSettlementBooking(tx, trade.settlement_transaction_id) : undefined;

  if (!brokerage || !security || !settlement) {
    throw new HttpError(409, "This trade has no cash booking.");
  }

  if (brokerage.archived_at !== null || settlement.account_archived_at !== null) {
    throw new HttpError(409, archivedAccountMessage);
  }

  return {
    trade,
    brokerage,
    security,
    settlement,
    ownEntry: settlement.provider_reference.startsWith(tradeSettlementPrefix)
  };
}

/** Replaces the cash entry a trade booked for itself with an existing booking of the same payment, so the payment is listed and counted once. */
export async function linkTradeSettlement(id: string, payload: unknown) {
  const input = settlementLinkInput.parse(payload);

  await withLease(syncLease, settlementLeaseMessage, () => withSecurityTransaction(async tx => {
    const {
      trade,
      security,
      settlement,
      ownEntry
    } = await requireSettledTrade(tx, id);

    if (!ownEntry) {
      throw new HttpError(409, "This trade is already linked with a booking. Unlink it first.");
    }

    const bookingId = await attachSettlementBooking(tx, input.transaction_id, {
      side: trade.side,
      date: trade.date,
      cash_minor: settlement.amount_minor,
      currency: security.currency
    });

    await saveTradeSettlement(tx, trade.id, bookingId);
    await deleteSettlementEntry(tx, settlement.id);
  }));

  return {
    ok: true
  };
}

/** Releases a linked booking on a manual account and gives the trade its own cash entry there again, so both are listed. A bank-linked account takes no such entry, so a trade on it is removed instead. */
export async function unlinkTradeSettlement(id: string) {
  await withLease(syncLease, settlementLeaseMessage, () => withSecurityTransaction(async tx => {
    const {
      trade,
      brokerage,
      security,
      settlement,
      ownEntry
    } = await requireSettledTrade(tx, id);

    if (ownEntry) {
      throw new HttpError(409, "This trade is not linked with another booking.");
    }

    if (settlement.account_provider !== "manual") {
      throw new HttpError(409, "A trade on a bank-linked account needs its bank booking. Remove the trade instead.");
    }

    const entryId = randomUUID();

    await insertSettlementEntry(tx, {
      id: entryId,
      trade_id: trade.id,
      account_id: settlement.account_id,
      date: trade.date,
      amount_minor: settlement.amount_minor,
      currency: security.currency,
      type: trade.side,
      counterparty: brokerage.name,
      description: tradeDescription(trade.side, quantityText(trade.quantity_micros), security.name)
    });
    await saveTradeSettlement(tx, trade.id, entryId);
    await releaseSettlementBooking(tx, settlement);
  }));

  return {
    ok: true
  };
}

/** Existing bookings that could be the cash side of a trade of the given signed amount on a date. */
export async function settlementCandidates(accountId: string, query: URLSearchParams) {
  const input = settlementCandidatesQuery.parse(Object.fromEntries(query));
  const account = await findBrokerageAccount(await database(), accountId);

  if (!account) {
    throw new HttpError(404, "Brokerage account not found.");
  }

  return readSettlementCandidates(account.currency, input.amount_minor, input.date);
}
