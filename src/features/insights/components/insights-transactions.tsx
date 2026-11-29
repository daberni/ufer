"use client";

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

/** The overview's recent-transactions excerpt for the selected range and category, ending the insights. */
export function InsightsTransactions({
  range,
  category
}: {
  range: PeriodRange;
  category: string | null;
}) {
  const t = useTranslations("insights.transactions");
  const locale = useLocale();
  const currency = useCurrency();
  const categories = useAreaResult(useCategories());
  const list = useAreaResult(useRangeTransactions(range, currency, category ?? ""));

  return (
    <TransactionsPanel
      view="overview"
      title={t("title", {
        period: rangeTitle(range, locale)
      })}
      viewAllHref={rangeTransactionsHref(range, currency, category ?? "")}
      categories={categories}
      list={list}
      page={1}
      emptyState={<Empty title={t("emptyTitle")}>{t("empty")}</Empty>}
    />
  );
}
