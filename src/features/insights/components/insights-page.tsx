"use client";

import { useId, useState } from "react";
import styles from "../../reports/components/cash-flow-insights.module.css";
import { useTranslations } from "next-intl";
import { PeriodBar } from "@/components/ui/period-bar";
import { InsightsSummary } from "./insights-summary";
import { InsightsChart } from "./insights-chart";
import { InsightsBreakdown } from "./insights-breakdown";
import { InsightsTransactions } from "./insights-transactions";
import { defaultRange, selectRange, useInsightsCategory, useInsightsRange } from "@/features/insights/insights-location";
import { daySpanLabel, rangeTitle } from "@/features/insights/range-format";
import { useLocale } from "@/client/locale-provider";
import { today } from "@/lib/time";
import { useInsights, useNetWorthChange } from "@/features/insights/queries";
import { accountGroups, useAccounts } from "@/features/accounts/queries";
import { useChartDetails } from "@/features/reports/use-chart-details";
import { useCurrency } from "@/client/use-app-url";
import { mapArea, useAreaResult, type Area } from "@/components/ui/use-area-result";
import { comparisonSpans, serializeRange, spanToJson, type PeriodRange } from "@/lib/period-range";
import { filterInsights } from "@/features/insights/category-filter";
import type { ColumnSelection, Insights } from "@/features/insights/types";

/** The label of the span the selected range is compared with: the previous interval, or its first days while the range runs. */
function comparisonLabel(range: PeriodRange, locale: string) {
  const spans = comparisonSpans(range, today());

  return spans.partial ? daySpanLabel(spanToJson(spans.previous), locale) : rangeTitle(spans.previous, locale);
}

/** The insights view: one period bar drives the summary, the interval columns and the breakdown that follows the active column. Choosing a column (or one of its bars) shows its transactions in the closing excerpt. A category narrows the summary, columns, breakdown and excerpt to it. */
export function InsightsPage() {
  const t = useTranslations("insights.period");
  const locale = useLocale();
  const range = useInsightsRange();
  const category = useInsightsCategory();
  const currency = useCurrency();
  const accounts = useAreaResult(useAccounts());
  const currencies = mapArea(accounts, data => accountGroups(data, currency).currencies);
  const insights = useAreaResult(useInsights(range, currency));
  const netWorthChange = useAreaResult(useNetWorthChange(range, currency));
  // The net-worth change covers every account, so a category narrows only the flows.
  const flows = category ? mapArea(insights, data => filterInsights(data, category)) : insights;
  // The range, currency and category own the column selection's lifetime; changing any starts from the selected range again.
  const scope = `${serializeRange(range)}:${currency}:${category ?? ""}`;
  const [chosen, setChosen] = useState<{
    scope: string;
    selection: ColumnSelection;
  } | null>(null);
  const selection = chosen?.scope === scope ? chosen.selection : null;
  const select = (next: ColumnSelection | null) => setChosen(next && {
    scope,
    selection: next
  });

  return (
    <>
      <PeriodBar
        range={range}
        defaultRange={defaultRange()}
        onSelect={next => {
          if (next) {
            selectRange(next);
          }
        }}
        note={t("versus", {
          period: comparisonLabel(range, locale)
        })}
        currencies={currencies}
      />
      <InsightsSummary insights={flows} netWorthChange={netWorthChange} />
      <InsightsPanels
        key={scope}
        range={range}
        insights={flows}
        allCategories={insights}
        category={category}
        selection={selection}
        onSelect={select}
        onClear={() => select(null)}
      />
      <InsightsTransactions
        range={range}
        category={category}
        selection={selection}
        onClear={() => select(null)}
      />
    </>
  );
}

function InsightsPanels({
  range,
  insights,
  allCategories,
  category,
  selection,
  onSelect,
  onClear
}: {
  range: PeriodRange;
  insights: Area<Insights>;
  /** The insights before narrowing to a category, which size the breakdown so selecting a category keeps its height. */
  allCategories: Area<Insights>;
  category: string | null;
  selection: ColumnSelection | null;
  onSelect: (selection: ColumnSelection) => void;
  onClear: () => void;
}) {
  const detailsId = useId();
  const {
    activeKey,
    clear,
    regionProps,
    targetProps
  } = useChartDetails();

  return (
    <div className={styles["analytics-grid"]} {...regionProps}>
      <InsightsChart
        range={range}
        insights={insights}
        activeKey={activeKey}
        selectedKey={selection?.key ?? null}
        onSelect={onSelect}
        onChosenHidden={onClear}
        targetProps={targetProps}
        detailsId={detailsId}
        onSelectionHidden={clear}
      />
      <InsightsBreakdown
        insights={insights}
        allCategories={allCategories}
        activeKey={activeKey ?? selection?.key ?? null}
        id={detailsId}
        category={category}
      />
    </div>
  );
}
