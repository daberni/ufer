"use client";

import ui from "../../../components/ui/primitives.module.css";

import { clsx } from "clsx";
import styles from "./account-cash-flow.module.css";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { TransferIcon } from "@/features/transactions/components/transfer-icon";
import { periodLabel } from "@/lib/date-format";
import { periodFromJson, periodToJson } from "@/lib/period";
import { money } from "@/lib/money";
import { valueMask, withPlaceholder } from "@/components/ui/result-presentation";
import { FailureCover } from "@/components/ui/area-placeholder";
import { usePeriod } from "@/client/use-app-url";
import type { Area } from "@/components/ui/use-area-result";
import type { AccountCashFlow } from "@/features/reports/types";
import { useLocale } from "@/client/locale-provider";
import { useTranslations } from "next-intl";

type Props = {
  cashFlow: Area<AccountCashFlow>;
  /** The account's currency, for the placeholder before the first results. */
  currency: string;
};

/** An account's income, spending and categorized transfers in the selected period. */
export function AccountCashFlowSummary({
  cashFlow: area,
  currency
}: Props) {
  const t = useTranslations("reports.accountCashFlow");
  const locale = useLocale();
  const selectedPeriod = usePeriod();
  const cashFlow = withPlaceholder(area, () => ({
    period: periodToJson(selectedPeriod),
    currency,
    income: 0,
    expenses: 0,
    transfersIn: 0,
    transfersOut: 0
  }));
  const flows = cashFlow.data;
  const mask = valueMask(cashFlow.status);
  const transfers = flows.transfersIn - flows.transfersOut;

  return (
    <section className={clsx(ui["panel"], styles["cash-flow"])} aria-busy={cashFlow.status === "loading"}>
      <div className={ui["card-heading"]}>
        <h2>{t("title")}</h2>
        <span className={clsx(ui["subtle"], mask)}>{periodLabel(periodFromJson(flows.period), locale, t("allMonths"))}</span>
      </div>
      <dl className={styles["flows"]}>
        <div>
          <dt>
            <span className={clsx(styles["flow-icon"], styles["incoming"])} aria-hidden="true">
              <ArrowDownLeft size={17} />
            </span>
            {t("income")}
          </dt>
          <dd className={clsx(ui["positive"], mask)}>{money(flows.income, flows.currency, locale)}</dd>
        </div>
        <div>
          <dt>
            <span className={clsx(styles["flow-icon"], styles["outgoing"])} aria-hidden="true">
              <ArrowUpRight size={17} />
            </span>
            {t("spending")}
          </dt>
          <dd className={mask}>{money(flows.expenses, flows.currency, locale)}</dd>
        </div>
        <div>
          <dt>
            <span className={styles["flow-icon"]} aria-hidden="true">
              <TransferIcon size={17} />
            </span>
            {t("transfers")}
          </dt>
          <dd className={mask}>
            {money(transfers, flows.currency, locale)}
            <small>{t("transfersDetail", {
              incoming: money(flows.transfersIn, flows.currency, locale),
              outgoing: money(flows.transfersOut, flows.currency, locale)
            })}</small>
          </dd>
        </div>
      </dl>
      {area.status === "pending" && area.failure && <FailureCover failure={area.failure} failureTitle={t("failure")} />}
    </section>
  );
}
