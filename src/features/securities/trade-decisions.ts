import { ValidationError } from "@/lib/errors";
import type { TradeSide } from "./trade-sides";

/** Days a booking may lie before or after its trade date to be its cash side, as for linking transfers. */
export const settlementWindowDays = 14;

export type TradeAmounts = {
  side: TradeSide;
  gross_minor: number;
  fee_minor: number;
  tax_minor: number;
};

/** The signed cash movement on the settlement account: a buy pays its gross amount, fees and taxes; a sale receives its gross amount less fees and taxes. */
export function tradeCashAmount(trade: TradeAmounts) {
  const gross = BigInt(trade.gross_minor);
  const costs = BigInt(trade.fee_minor) + BigInt(trade.tax_minor);
  const exact = trade.side === "buy" ? -(gross + costs) : gross - costs;
  const amount = Number(exact);

  if (!Number.isSafeInteger(amount)) {
    throw new ValidationError("The trade's cash amount is too large.");
  }

  if (amount === 0) {
    throw new ValidationError("A trade must move cash on the settlement account.");
  }

  return amount;
}

export type SettlementBooking = {
  type: string;
  account_kind: string;
  account_archived_at: string | null;
  date: string;
  amount_minor: number;
  currency: string;
  transfer_id: string | null;
  trade_leg: number;
  split: number;
};

export type SettlementRefusal = "not_cash_booking" | "archived_account" | "currency_mismatch" | "amount_mismatch" | "linked" | "split" | "outside_window";

/** Why an existing booking cannot become the cash side of a trade, or null when it can; the booking stays the source of truth for its amount and date. An excluded booking is allowed, since linking counts it again in place of the trade's own entry. */
export function settlementRefusal(booking: SettlementBooking, expected: {
  amount_minor: number;
  currency: string;
  daysApart: number;
}): SettlementRefusal | null {
  // Opening balances and adjustments set an account's balance; they are no payments.
  if (booking.account_kind === "brokerage" || booking.type === "opening_balance" || booking.type === "adjustment") {
    return "not_cash_booking";
  }

  if (booking.account_archived_at !== null) {
    return "archived_account";
  }

  if (booking.currency !== expected.currency) {
    return "currency_mismatch";
  }

  if (booking.amount_minor !== expected.amount_minor) {
    return "amount_mismatch";
  }

  if (booking.transfer_id !== null || booking.trade_leg) {
    return "linked";
  }

  if (booking.split) {
    return "split";
  }

  if (Math.abs(expected.daysApart) > settlementWindowDays) {
    return "outside_window";
  }

  return null;
}
