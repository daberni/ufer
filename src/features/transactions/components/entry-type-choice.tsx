"use client";

import styles from "./entry-type-choice.module.css";

import { ArrowDownLeft, ArrowUpRight, Flag, Scale } from "lucide-react";
import { TransferIcon } from "./transfer-icon";
import { useTranslations } from "next-intl";

/** The everyday types; their amount is entered without a sign and takes its direction from the type. */
export const newEntryTypes = ["expense", "income", "transfer"] as const;

/** Types that set up or correct a manual account's balance; their amount keeps its sign. */
export const balanceEntryTypes = ["opening_balance", "adjustment"] as const;

export type NewEntryType = typeof newEntryTypes[number] | typeof balanceEntryTypes[number];

export function isBalanceEntryType(type: NewEntryType) {
  return (balanceEntryTypes as readonly string[]).includes(type);
}

const icons = {
  expense: ArrowUpRight,
  income: ArrowDownLeft,
  transfer: TransferIcon,
  opening_balance: Flag,
  adjustment: Scale
};

/** Expense, income or transfer as one segmented choice at the start of the entry form, with the rarer balance types as small chips below; all five are one radio group. */
export function EntryTypeChoice({
  value,
  onChange
}: {
  value: NewEntryType;
  onChange: (type: NewEntryType) => void;
}) {
  const t = useTranslations("transactions");

  function option(type: NewEntryType, className: string) {
    const Icon = icons[type];

    return (
      <label key={type} className={styles[className]}>
        <input
          className={styles["input"]}
          type="radio"
          name="type"
          value={type}
          checked={value === type}
          onChange={() => onChange(type)}
        />
        <Icon size={className === "chip" ? 14 : 16} aria-hidden="true" />
        {t(`types.${type}`)}
      </label>
    );
  }

  return (
    <fieldset className={styles["choice"]}>
      <legend className={styles["legend"]}>{t("manual.type")}</legend>
      <div className={styles["segments"]}>
        {newEntryTypes.map(type => option(type, "segment"))}
      </div>
      <div className={styles["chips"]}>
        {balanceEntryTypes.map(type => option(type, "chip"))}
      </div>
    </fieldset>
  );
}
