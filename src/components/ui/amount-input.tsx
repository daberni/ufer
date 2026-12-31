"use client";

import ui from "./primitives.module.css";

import { useId, useState, type InputHTMLAttributes } from "react";
import { useTranslations } from "next-intl";
import { useLocale } from "@/client/locale-provider";
import { currencyExponent, localizedAmount, readAmount, type AmountProblem } from "@/lib/money";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "inputMode" | "pattern" | "onChange"> & {
  currency: string;
  /** An amount in minor units for the placeholder, unless one is given, and the format message, shown in the locale's number format. */
  example: number;
  onAmount?: (text: string) => void;
};

/**
 * An amount field that accepts decimal comma and decimal point in the locale's number format. An unreadable amount blocks the surrounding form with a translated message, shown below the
 * field once the person leaves it or submits; the form reads the text and converts it with canonicalAmount.
 */
export function AmountInput({
  currency,
  example,
  onAmount,
  onBlur,
  onInvalid,
  ...input
}: Props) {
  const t = useTranslations("common.amount");
  const locale = useLocale();
  const errorId = useId();
  // The problem follows the currency, which the surrounding form may change after the amount was typed.
  const [text, setText] = useState(String(input.defaultValue ?? ""));
  const [shown, setShown] = useState(false);
  const problem = text.trim() === "" ? null : readAmount(text, currency, locale).problem ?? null;
  const message = problem ? problemMessage(problem) : "";

  function problemMessage(kind: AmountProblem) {
    if (kind === "decimals") {
      return t("decimals", {
        digits: currencyExponent(currency) ?? 2
      });
    }

    return kind === "range" ? t("range") : t("format", {
      example: localizedAmount(example, currency, locale)
    });
  }

  return (
    <>
      <input
        {...input}
        ref={element => {
          element?.setCustomValidity(message);
        }}
        inputMode="decimal"
        placeholder={input.placeholder ?? localizedAmount(example, currency, locale)}
        aria-invalid={(shown && problem !== null) || undefined}
        aria-describedby={shown && problem ? errorId : input["aria-describedby"]}
        onChange={event => {
          setText(event.target.value);
          onAmount?.(event.target.value);
        }}
        onBlur={event => {
          setShown(true);
          onBlur?.(event);
        }}
        onInvalid={event => {
          setShown(true);
          onInvalid?.(event);

          // The message below the field replaces the browser's bubble; focus still moves to the first field to correct.
          if (problem) {
            const field = event.currentTarget;

            event.preventDefault();

            if (field.form?.querySelector(":invalid") === field) {
              field.focus();
            }
          }
        }}
      />
      {shown && problem && <span id={errorId} className={ui["error-text"]}>{message}</span>}
    </>
  );
}
