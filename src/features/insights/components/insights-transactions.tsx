"use client";

import ui from "../../../components/ui/primitives.module.css";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { TransactionsPanel } from "@/features/transactions/components/transactions-panel";
import { useCategories } from "@/features/categorization/queries";
import { rangeTitle } from "@/features/insights/range-format";
import { useRangeTransactions } from "@/features/insights/queries";
import { Empty } from "@/components/ui/empty-state";
import { useAreaResult } from "@/components/ui/use-area-result";
import { useLocale } from "@/client/locale-provider";
import { useCurrency } from "@/client/use-app-url";
import { rangeTransactionsHref } from "@/client/app-location";
import type { PeriodRange } from "@/lib/period-range";
import type { ColumnSelection } from "@/features/insights/types";

const titles = {
  "": "title",
  income: "incomeTitle",
  expense: "expensesTitle"
} as const;

/** The overview's recent-transactions excerpt for the chosen chart column, otherwise the selected range, within the account and category; it ends the insights. */
export function InsightsTransactions({
  range,
  account,
  category,
  selection,
  onClear
}: {
  range: PeriodRange;
  account: string;
  category: string | null;
  /** The chart column, and possibly one of its flows, the excerpt shows instead of the whole range. */
  selection: ColumnSelection | null;
  onClear: () => void;
}) {
  const t = useTranslations("insights.transactions");
  const locale = useLocale();
  const currency = useCurrency();
  const shown = selection?.range ?? range;
  const type = selection?.type ?? "";
  const categories = useAreaResult(useCategories());
  const list = useAreaResult(useRangeTransactions(shown, currency, account, category ?? "", type));

  return (
    <TransactionsPanel
      view="overview"
      title={t(titles[type], {
        period: rangeTitle(shown, locale)
      })}
      action={selection && (
        <button type="button" className={ui["text-button"]} onClick={onClear}>
          <X size={15} aria-hidden="true" />
          {t("showRange", {
            period: rangeTitle(range, locale)
          })}
        </button>
      )}
      viewAllHref={rangeTransactionsHref(shown, currency, account, category ?? "", type)}
      categories={categories}
      list={list}
      page={1}
      emptyState={<Empty title={t("emptyTitle")}>{t("empty")}</Empty>}
    />
  );
}
