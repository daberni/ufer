import type { PerformancePoint } from "./performance";
import type { LegSide } from "./trade-sides";

export type PricePoint = {
  date: string;
  close_micros: number;
};

/** A holding today as the trades endpoint reports it; a holding without any price counts at its cost basis. */
export type Holding = {
  security_id: string;
  security_name: string;
  quantity_micros: number;
  cost_minor: number;
  realized_minor: number;
  status: "current" | "stale" | "missing";
  value_minor: number;
  price: PricePoint | null;
};

export type Trade = {
  id: string;
  security_id: string;
  security_name: string;
  currency: string;
  date: string;
  /** A transfer row is one leg of a transfer between brokerage accounts; its gross amount is the cost basis it carried and its price that cost per unit. */
  side: LegSide;
  sequence: number;
  quantity_micros: number;
  price_micros: number;
  gross_minor: number;
  fee_minor: number;
  tax_minor: number;
  settlement_transaction_id: string | null;
  settlement_account_id: string | null;
  settlement_account_name: string | null;
  settlement_counterparty: string | null;
  settlement_description: string | null;
  transfer: {
    counterpart_account_id: string;
    counterpart_account_name: string;
  } | null;
  /** The gain a sale realized against the moving-average cost; null for a buy. */
  realized_minor: number | null;
};

/** Total and previous-trading-day change; see `changeSummary`. A null day means there is no honest figure. */
/** A time-weighted return since the first trade, dated by that trade. */
export type TotalReturn = {
  ratio: number;
  since: string;
};

export type ChangeSummary = {
  total: {
    gain_minor: number;
    /** The part of `gain_minor` locked in by sales; the rest is unrealized. */
    realized_minor: number;
    /** Buys including fees minus sale proceeds after fees: the money still put in. */
    invested_minor: number;
    unpriced: number;
  };
  day: {
    change_minor: number;
    ratio: number;
    date: string;
    /** The earlier price date the change is measured from; weekends and holidays put it more than a day back. */
    previous_date: string;
    /** Whether holdings' latest two prices fall on different dates, so `date` and `previous_date` describe only the newest. */
    mixed_dates: boolean;
    excluded: number;
  } | null;
  excluded: number;
};

export type BrokerageTrades = {
  account_id: string;
  currency: string;
  trades: Trade[];
  valuation: {
    value_minor: number;
    missing: number;
    stale: number;
    holdings: Holding[];
  };
  summary: ChangeSummary;
};

/** One holding with its trades and transfers newest first and its security's stored closes newest first, adjusted to today's share units. */
export type BrokerageHolding = {
  account_id: string;
  currency: string;
  security: Security;
  holding: Holding;
  trades: Trade[];
  prices: PricePoint[];
};

export type BrokeragePerformance = {
  account_id: string;
  currency: string;
  /** The date the series is computed through; ranges end here even when the series ends earlier with a closing. */
  as_of: string;
  /** Holdings without any price, counted at cost and so without performance. */
  missing: number;
  points: PerformancePoint[];
};

/** All active brokerage accounts' performance, one series per currency. */
export type CombinedBrokeragePerformance = {
  currencies: (Omit<BrokeragePerformance, "account_id"> & {
    account_ids: string[];
    summary: ChangeSummary;
    /** The time-weighted return of the active accounts alone, the same scope as `summary`; `points` also covers archived accounts' history. */
    total_return: TotalReturn | null;
  })[];
};

export type Security = {
  id: string;
  isin: string | null;
  name: string;
  currency: string;
  provider: string | null;
  provider_symbol: string | null;
  venue: string | null;
  price_checked_at: string | null;
  price_error: string | null;
};

export type SecurityList = {
  price_source: {
    configured: boolean;
    provider: string | null;
    message: string | null;
  };
  securities: Security[];
};

export type Listing = {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  isin: string | null;
};

export type SettlementCandidate = {
  id: string;
  account_id: string;
  account_name: string;
  date: string;
  amount_minor: number;
  currency: string;
  counterparty: string;
  description: string;
  /** Whether the booking is excluded; linking it counts it again. */
  hidden: boolean;
};
