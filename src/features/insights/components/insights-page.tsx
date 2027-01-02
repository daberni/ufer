"use client";

import { useEffect, useId, useState } from "react";
import styles from "../../reports/components/cash-flow-insights.module.css";
import own from "./insights-page.module.css";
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
import { accountGroups, filterableAccounts, useAccounts } from "@/features/accounts/queries";
import { AccountFilter } from "@/features/transactions/components/account-filter";
import { useChartDetails } from "@/features/reports/use-chart-details";
import { useAccountFilter, useCurrency, useDropAccountFilter } from "@/client/use-app-url";
import { mapArea, useAreaResult, type Area } from "@/components/ui/use-area-result";
import { comparisonSpans, serializeRange, spanToJson, type PeriodRange } from "@/lib/period-range";
import { filterInsights } from "@/features/insights/category-filter";
import type { ColumnSelection, Insights } from "@/features/insights/types";

/** The label of the span the selected range is compared with: the previous interval, or its first days while the range runs. */
function comparisonLabel(range: PeriodRange, locale: string) {
  const spans = comparisonSpans(range, today());

  return spans.partial ? daySpanLabel(spanToJson(spans.previous), locale) : rangeTitle(spans.previous, locale);
}

/** The insights view: one period bar drives the summary, the interval columns and the breakdown that follows the active column. Choosing a column (or one of its bars) shows its transactions in the closing excerpt. An account narrows every figure to it, a category the summary, columns, breakdown and excerpt. */
export function InsightsPage() {
  const t = useTranslations("insights.period");
  const locale = useLocale();
  const range = useInsightsRange();
  const selectedAccount = useAccountFilter();
  const dropAccountFilter = useDropAccountFilter();
  const category = useInsightsCategory();
  const currency = useCurrency();
  const accounts = useAreaResult(useAccounts());
  const unknownAccount = selectedAccount !== "" && accounts.status === "ready" && !accounts.data.some(item => item.id === selectedAccount);
  const account = unknownAccount ? "" : selectedAccount;
  const currencies = mapArea(accounts, data => accountGroups(data, currency).currencies);
  const insights = useAreaResult(useInsights(range, currency, account));
  const netWorthChange = useAreaResult(useNetWorthChange(range, currency, account));

  useEffect(() => {
    if (unknownAccount) {
      dropAccountFilter();
    }
  }, [unknownAccount, dropAccountFilter]);

  // The net-worth change covers every booking, so a category narrows only the flows.
  const flows = category ? mapArea(insights, data => filterInsights(data, category)) : insights;
  // The range, currency, account and category own the column selection's lifetime; changing any starts from the selected range again.
  const scope = `${serializeRange(range)}:${currency}:${account}:${category ?? ""}`;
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
        filter={<AccountFilter className={own["account-filter"]} accounts={filterableAccounts(accounts.data ?? [], currency, account)} />}
        currencies={currencies}
      />
      <InsightsSummary insights={flows} netWorthChange={netWorthChange} account={account} />
      <InsightsPanels
        key={scope}
        range={range}
        insights={flows}
        account={account}
        category={category}
        selection={selection}
        onSelect={select}
        onClear={() => select(null)}
      />
      <InsightsTransactions
        range={range}
        account={account}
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
  account,
  category,
  selection,
  onSelect,
  onClear
}: {
  range: PeriodRange;
  insights: Area<Insights>;
  account: string;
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
        narrowed={account !== "" || category !== null}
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
        activeKey={activeKey ?? selection?.key ?? null}
        id={detailsId}
        account={account}
        category={category}
      />
    </div>
  );
}
