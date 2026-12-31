"use client";

import ui from "../../../components/ui/primitives.module.css";

import { PayeeInput } from "./payee-input";
import { AmountInput } from "@/components/ui/amount-input";
import { today } from "@/lib/time";
import { useTranslations } from "next-intl";

/** The values an entry form starts with; the amount as a signed decimal in the locale's number format. */
export type EntryDefaults = {
  date: string;
  amount: string;
  counterparty: string;
  description: string;
};

type Props = {
  defaults?: EntryDefaults;
  currency: string;
  /** Whether the amount carries its direction as a sign; a new booking takes it from the chosen type instead. */
  signed: boolean;
  /** Shows the payee field; a transfer between manual accounts names the other account instead. */
  payee: boolean;
  /** The account whose linked booking fixes the date and amount; they are then read-only. */
  followedAccount?: string;
  onAmount?: (amount: string) => void;
};

/** Date, amount, payee and description of a transaction entered in Ufer; submitted with the surrounding form. */
export function EntryFields({
  defaults,
  currency,
  signed,
  payee,
  followedAccount,
  onAmount
}: Props) {
  const t = useTranslations("transactions.entry");
  const latestDate = today().toString();
  const locked = followedAccount !== undefined;

  return (
    <>
      <div className={ui["form-grid"]}>
        <label>
          {t("date")}
          <input
            name="date"
            type="date"
            required
            readOnly={locked}
            defaultValue={defaults?.date ?? latestDate}
            max={latestDate}
          />
        </label>
        <label>
          {t("amount")}
          <AmountInput
            name="amount"
            required
            readOnly={locked}
            currency={currency}
            example={signed ? -1250 : 1250}
            defaultValue={defaults?.amount}
            onAmount={onAmount}
          />
        </label>
      </div>
      {(locked || signed) && (
        <p className={ui["form-hint"]}>{locked ? t("followsLinked", {
          account: followedAccount
        }) : t("amountHint")}</p>
      )}
      {payee && (
        <PayeeInput
          label={t("payee")}
          name="counterparty"
          maxLength={500}
          defaultValue={defaults?.counterparty}
        />
      )}
      <label>
        {t("description")}
        <input
          name="description"
          maxLength={2000}
          defaultValue={defaults?.description}
        />
      </label>
    </>
  );
}
