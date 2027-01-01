"use client";

import ui from "../../../components/ui/primitives.module.css";
import styles from "./rule-form.module.css";

import { Temporal } from "temporal-polyfill";
import { useLocale } from "@/client/locale-provider";
import { describeDate } from "@/lib/date-format";
import { useTranslations } from "next-intl";
import { signedMoney } from "@/lib/money";
import type { Category, RulePreviewTransaction } from "@/features/categorization/types";
import { ArrowRight } from "lucide-react";
import { CategoryLabel } from "./category-label";

export type RuleMatchList = {
  /** Every transaction the rule decides, manual assignments included. */
  total: number;
  /** Matched transactions without a manual category whose category, type or counter account would change. */
  changing: number;
  /** Manual assignments whose category the rule would replace when adopted and that are not already counted as changing. */
  manualDiffering: number;
  transactions: RulePreviewTransaction[];
};

type Outcome = "changes" | "overrides" | "same" | "manual" | "retyped";

/** What saving the rule would do to a listed transaction's category, type or counter account. */
function outcomeOf(transaction: RulePreviewTransaction, categoryId: string | null, adoptManual: boolean): Outcome {
  if (transaction.released) {
    return "changes";
  }

  if (transaction.manual && !adoptManual) {
    // The manual category stays, but the rule still sets the automatic type.
    return transaction.type_changes ? "retyped" : "manual";
  }

  if (categoryId !== null && transaction.category_id === categoryId && !transaction.type_changes) {
    return "same";
  }

  return transaction.manual ? "overrides" : "changes";
}

/** The transactions a drafted rule matches, collapsed behind their count. */
/** The count line, with how many categories would change; adopted manual assignments count once the option is chosen. */
function matchSummary(matches: RuleMatchList, adoptManual: boolean, t: ReturnType<typeof useTranslations<"categorization.matches">>) {
  const changing = matches.changing + (adoptManual ? matches.manualDiffering : 0);

  if (changing === 0) {
    return t("summaryUnchanged", {
      total: matches.total
    });
  }

  return t("summary", {
    total: matches.total,
    changing
  });
}

export function RuleMatches({
  matches,
  categories,
  categoryId,
  adoptManual
}: {
  matches: RuleMatchList;
  categories: Category[];
  categoryId: string | null;
  adoptManual: boolean;
}) {
  const locale = useLocale();
  const t = useTranslations("categorization.matches");
  const hidden = matches.total - matches.transactions.length;

  return (
    <details>
      <summary className={styles["matches-summary"]}>{matchSummary(matches, adoptManual, t)}</summary>
      <ul className={styles["match-list"]}>
        {matches.transactions.map(transaction => {
          const date = describeDate(Temporal.PlainDate.from(transaction.date), locale);
          const category = categories.find(candidate => candidate.id === transaction.category_id);
          const outcome = outcomeOf(transaction, categoryId, adoptManual);
          const ruleCategory = categories.find(candidate => candidate.id === categoryId);
          const changing = (outcome === "changes" || outcome === "overrides") && ruleCategory !== undefined && transaction.category_id !== categoryId && !transaction.released;

          return (
            <li key={transaction.id} className={styles["match"]}>
              <time className={styles["match-date"]} dateTime={date.dateTime}>{date.label}</time>
              <span className={styles["match-payee"]}>{transaction.payee || transaction.description || t("noPayee")}</span>
              <span className={styles["match-amount"]}>{signedMoney(transaction.amount_minor, transaction.currency, locale)}</span>
              <span className={styles["match-category"]}>
                <CategoryLabel category={category ?? "uncategorized"} />
                {changing && (
                  <>
                    <ArrowRight className={styles["arrow"]} size={14} aria-label={t("to")} />
                    <CategoryLabel category={ruleCategory} />
                  </>
                )}
              </span>
              <span className={styles[`outcome-${outcome}`]}>{t(`outcomes.${outcome}`)}</span>
            </li>
          );
        })}
      </ul>
      {hidden > 0 && (
        <p className={ui["form-hint"]}>{t("hidden", {
          shown: matches.transactions.length,
          hidden
        })}</p>
      )}
    </details>
  );
}
