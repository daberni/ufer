"use client";

import ui from "./primitives.module.css";

import { useId, type ReactNode } from "react";
import { clsx } from "clsx";
import { useTranslations } from "next-intl";
import styles from "./period-bar.module.css";
import { rangeTitle } from "@/features/insights/range-format";
import { CurrencyChoice } from "@/features/accounts/components/currency-choice";
import { PeriodStepper } from "@/components/ui/period-stepper";
import { changeInterval, customRange, intervals, maximumCustomDays, rangeContaining, rangeDays, serializeRange, shiftRange, type Interval, type PeriodRange } from "@/lib/period-range";
import { today, validDate } from "@/lib/time";
import { Temporal } from "temporal-polyfill";
import { useLocale } from "@/client/locale-provider";
import type { Area } from "@/components/ui/use-area-result";

type Props = {
  /** The selected range; null for all months, which only a bar offering them selects. */
  range: PeriodRange | null;
  /** The range the view shows without a choice; the reset returns to it. */
  defaultRange: PeriodRange;
  /** Selects a range, or all months (null). */
  onSelect: (range: PeriodRange | null) => void;
  /** Offers all months as a further choice after the intervals. */
  offersAllMonths?: boolean;
  /** A note on the selection after the stepper, such as what it is compared with. */
  note?: string;
  /** A further filter of the view after the period, such as the insights' account. */
  filter?: ReactNode;
  /** The currencies in use and the selected one; until they load, no currency choice is offered. */
  currencies: Area<string[]>;
};

type Choice = Interval | "all";

/** The period selection shared by the insights and the transactions: an interval, a stepper through it and, for a custom interval, its first and last day. */
export function PeriodBar({
  range,
  defaultRange,
  onSelect,
  offersAllMonths = false,
  note,
  filter,
  currencies
}: Props) {
  const t = useTranslations("common.periodBar");
  const locale = useLocale();
  const name = useId();
  const choices: Choice[] = offersAllMonths ? [...intervals, "all"] : intervals;
  const selected: Choice = range?.interval ?? "all";
  const isDefault = range !== null && serializeRange(range) === serializeRange(defaultRange);

  function choose(choice: Choice) {
    if (choice === "all") {
      onSelect(null);
    } else {
      // From all months, an interval starts at the one containing today.
      onSelect(changeInterval(range ?? rangeContaining("month", today()), choice, today()));
    }
  }

  return (
    <div className={styles["period-bar"]} role="group" aria-label={t("label")}>
      <fieldset className={styles["intervals"]}>
        <legend className={ui["visually-hidden"]}>{t("label")}</legend>
        {choices.map(choice => (
          <label className={styles["interval"]} key={choice}>
            <input
              className={styles["interval-input"]}
              type="radio"
              name={name}
              value={choice}
              checked={selected === choice}
              onChange={() => choose(choice)}
            />
            {t(choice)}
          </label>
        ))}
      </fieldset>
      {range && (
        <div className={styles["stepper"]}>
          <PeriodStepper
            label={rangeTitle(range, locale)}
            previousLabel={t("previous")}
            nextLabel={t("next")}
            unit={range.interval === "custom" ? null : range.interval}
            selected={range.start}
            onSelect={start => {
              if (range.interval !== "custom") {
                onSelect(rangeContaining(range.interval, start));
              }
            }}
            onStep={steps => onSelect(shiftRange(range, steps))}
            onReset={isDefault ? null : () => onSelect(defaultRange)}
          />
        </div>
      )}
      {range?.interval === "custom" && <CustomRange key={`${range.start}:${range.end}`} range={range} onSelect={onSelect} />}
      {note && <span className={clsx(ui["subtle"], styles["note"])}>{note}</span>}
      {filter}
      <CurrencyChoice className={styles["currency"]} currencies={currencies.data ?? []} />
    </div>
  );
}

/** A custom range's first and last day; each completed date selects the range at once, swapping the ends when they are reversed. */
function CustomRange({
  range,
  onSelect
}: {
  range: PeriodRange;
  onSelect: (range: PeriodRange) => void;
}) {
  const t = useTranslations("common.periodBar");

  function change(end: "start" | "end", value: string) {
    if (!validDate(value)) {
      return;
    }

    const date = Temporal.PlainDate.from(value);
    const next = end === "start" ? customRange(date, range.end) : customRange(range.start, date);

    if (rangeDays(next) <= maximumCustomDays) {
      onSelect(next);
    }
  }

  return (
    <div className={styles["custom"]}>
      <label>
        <span>{t("from")}</span>
        <input type="date" defaultValue={range.start.toString()} onChange={event => change("start", event.target.value)} />
      </label>
      <label>
        <span>{t("to")}</span>
        <input type="date" defaultValue={range.end.toString()} onChange={event => change("end", event.target.value)} />
      </label>
    </div>
  );
}
