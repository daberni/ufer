"use client";

import ui from "./primitives.module.css";

import pickerStyles from "./period-picker.module.css";

import { clsx } from "clsx";
import { ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import type { Temporal } from "temporal-polyfill";
import { Tooltip } from "@/components/ui/tooltip";
import { PeriodPicker, type PickerUnit } from "@/components/ui/period-picker";

type Props = {
  label: string;
  previousLabel: string;
  nextLabel: string;
  /** The unit the picker offers; without one the label is shown as plain text, such as for a custom range. */
  unit: PickerUnit | null;
  selected: Temporal.PlainDate | null;
  onSelect: (start: Temporal.PlainDate) => void;
  onStep: (steps: number) => void;
  /** Disables stepping, such as while all months are selected. */
  stepDisabled?: boolean;
  /** Returns to the view's default range; null while the default is selected, which hides the reset but keeps its slot. */
  onReset: (() => void) | null;
};

/** The period picker shared by the period-aware views: previous and next buttons around a label that opens the picker, followed by a reset to the default range. */
export function PeriodStepper({
  label,
  previousLabel,
  nextLabel,
  unit,
  selected,
  onSelect,
  onStep,
  stepDisabled = false,
  onReset
}: Props) {
  const t = useTranslations("common.periodPicker");
  const nextRef = useRef<HTMLButtonElement>(null);
  const resetting = useRef(false);

  // The reset hides once the default range is shown, so its focus moves to the next button instead of the page.
  useEffect(() => {
    if (!onReset && resetting.current) {
      resetting.current = false;
      nextRef.current?.focus();
    }
  }, [onReset]);

  // A fragment, so each view lays the buttons and the label out in its own grid or row.
  return (
    <>
      <button
        type="button"
        className={ui["icon-button"]}
        aria-label={previousLabel}
        disabled={stepDisabled}
        onClick={() => onStep(-1)}
      >
        <ChevronLeft size={17} />
      </button>
      {unit ? (
        <PeriodPicker
          unit={unit}
          label={label}
          selected={selected}
          onSelect={onSelect}
        />
      ) : (
        <Tooltip text={label} describes={false} onlyWhenTruncated>
          {trigger => <strong {...trigger} className={pickerStyles["label"]} aria-live="polite">{label}</strong>}
        </Tooltip>
      )}
      <button
        ref={nextRef}
        type="button"
        className={ui["icon-button"]}
        aria-label={nextLabel}
        disabled={stepDisabled}
        onClick={() => onStep(1)}
      >
        <ChevronRight size={17} />
      </button>
      <Tooltip text={t("reset")} describes={false}>
        {trigger => (
          <button
            {...trigger}
            type="button"
            className={clsx(ui["icon-button"], pickerStyles["reset"])}
            aria-label={t("reset")}
            hidden={!onReset}
            onClick={() => {
              resetting.current = true;
              onReset?.();
            }}
          >
            <RotateCcw size={15} />
          </button>
        )}
      </Tooltip>
    </>
  );
}
