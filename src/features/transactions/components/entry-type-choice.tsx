"use client";

import styles from "./entry-type-choice.module.css";

import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";

/** The types a new booking starts with; its amount is entered without a sign and takes its direction from the type. */
export const newEntryTypes = ["expense", "income", "transfer"] as const;

export type NewEntryType = typeof newEntryTypes[number];

const icons = {
  expense: ArrowUpRight,
  income: ArrowDownLeft,
  transfer: ArrowLeftRight
};

/** Expense, income or transfer as one segmented choice at the start of the entry form. */
export function EntryTypeChoice({
  value,
  onChange
}: {
  value: NewEntryType;
  onChange: (type: NewEntryType) => void;
}) {
  const t = useTranslations("transactions");

  return (
    <fieldset className={styles["choice"]}>
      <legend className={styles["legend"]}>{t("manual.type")}</legend>
      <div className={styles["options"]}>
        {newEntryTypes.map(type => {
          const Icon = icons[type];

          return (
            <label key={type} className={styles["option"]}>
              <input
                className={styles["input"]}
                type="radio"
                name="entry-type"
                value={type}
                checked={value === type}
                onChange={() => onChange(type)}
              />
              <Icon size={16} aria-hidden="true" />
              {t(`types.${type}`)}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
