"use client";

import { PeriodBar } from "@/components/ui/period-bar";
import { selectPeriod } from "@/client/use-app-url";
import { allMonthsPeriod } from "@/lib/period";
import { rangeContaining, type PeriodRange } from "@/lib/period-range";
import { today } from "@/lib/time";
import type { Area } from "@/components/ui/use-area-result";

/** The transaction list's period: the insights' intervals plus all months, kept in the URL's period like a month. */
export function TransactionPeriodBar({
  range,
  currencies
}: {
  range: PeriodRange | null;
  currencies: Area<string[]>;
}) {
  return (
    <PeriodBar
      range={range}
      defaultRange={rangeContaining("month", today())}
      onSelect={next => selectPeriod(next ?? allMonthsPeriod)}
      offersAllMonths
      currencies={currencies}
    />
  );
}
