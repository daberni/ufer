"use client";

import ui from "../../../components/ui/primitives.module.css";
import summaryStyles from "../../accounts/components/account-summary.module.css";
import accountStyles from "../../accounts/components/account-presentation.module.css";
import figureStyles from "./change-figures.module.css";
import styles from "./holding-detail.module.css";

import { clsx } from "clsx";
import { Temporal } from "temporal-polyfill";
import { useTranslations } from "next-intl";
import { useLocale } from "@/client/locale-provider";
import { accountIcon } from "@/features/accounts/account-presentation";
import { dateWithYear } from "@/lib/date-format";
import { formatSignedPercent } from "@/lib/locale";
import { money, signedMoney } from "@/lib/money";
import { averageCostMicros } from "../holdings";
import type { Holding, Security } from "../types";
import { formatPrice, formatQuantity } from "./holding-format";

function tone(value: number) {
  return clsx(value > 0 && ui["positive"], value < 0 && ui["negative"]);
}

/**
 * A holding's value card in the account summary's layout: the security's name and ISIN, its value and the price it is valued with, then its shares, average cost, cost basis and gain.
 * A closed position shows what its sales realized instead.
 */
export function HoldingSummary({
  holding,
  security,
  currency,
  digits
}: {
  holding: Holding;
  security: Security;
  currency: string;
  digits: number;
}) {
  const t = useTranslations("securities.holdings");
  const position = useTranslations("securities.holding");
  const locale = useLocale();
  const Icon = accountIcon("brokerage");
  const held = holding.quantity_micros > 0;
  const priced = holding.status !== "missing" && holding.price !== null;
  const gain = holding.value_minor - holding.cost_minor;
  const averageCost = held ? averageCostMicros(holding.cost_minor, holding.quantity_micros, currency) : null;

  return (
    <section className={clsx(ui["panel"], summaryStyles["summary"])} aria-label={position("position")}>
      <div className={summaryStyles["header"]}>
        <span className={clsx(accountStyles["account-logo"], accountStyles["brokerage"])}>
          <Icon size={23} aria-hidden="true" />
        </span>
        <p className={summaryStyles["meta"]}>{[holding.security_name, security.isin].filter(Boolean).join(" · ")}</p>
      </div>
      <div className={summaryStyles["balance-row"]}>
        <strong className={summaryStyles["balance"]}>{held ? money(holding.value_minor, currency, locale) : t("sold")}</strong>
      </div>
      {held && (
        <p className={clsx(summaryStyles["status"], (!priced || holding.status === "stale") && styles["warning"])}>
          {priced ? [t("closingPrice", {
            date: dateWithYear(Temporal.PlainDate.from(holding.price!.date), locale)
          }), holding.status === "stale" ? t("notUpdatedRecently") : null].filter(Boolean).join(" · ") : [t("noPrice"), t("valuedAtCost"), security.price_error].filter(Boolean).join(" · ")}
        </p>
      )}
      <dl className={figureStyles["figures"]}>
        {held && (
          <>
            <div className={figureStyles["figure"]}>
              <dt>{t("columns.shares")}</dt>
              <dd><span>{formatQuantity(holding.quantity_micros, locale)}</span></dd>
            </div>
            {priced && (
              <div className={figureStyles["figure"]}>
                <dt>{t("columns.price")}</dt>
                <dd><span>{formatPrice(holding.price!.close_micros, currency, locale, digits)}</span></dd>
              </div>
            )}
            {averageCost !== null && (
              <div className={figureStyles["figure"]}>
                <dt>{t("columns.averageCost")}</dt>
                <dd><span>{formatPrice(averageCost, currency, locale, digits)}</span></dd>
              </div>
            )}
            <div className={figureStyles["figure"]}>
              <dt>{t("columns.costBasis")}</dt>
              <dd><span>{money(holding.cost_minor, currency, locale)}</span></dd>
            </div>
            {priced && (
              <div className={figureStyles["figure"]}>
                <dt>{t("columns.gain")}</dt>
                <dd>
                  <span className={tone(gain)}>{signedMoney(gain, currency, locale)}</span>
                  {holding.cost_minor > 0 && <small className={tone(gain)}>{formatSignedPercent(gain / holding.cost_minor, locale)}</small>}
                </dd>
              </div>
            )}
          </>
        )}
        {(!held || holding.realized_minor !== 0) && (
          <div className={figureStyles["figure"]}>
            <dt>{t("columns.realized")}</dt>
            <dd><span className={tone(holding.realized_minor)}>{signedMoney(holding.realized_minor, currency, locale)}</span></dd>
          </div>
        )}
      </dl>
    </section>
  );
}

/** The value card's layout for a held, priced position, held while the holding loads. */
export function HoldingSummarySkeleton() {
  const t = useTranslations("securities.holdings");
  const rows = [t("columns.shares"), t("columns.price"), t("columns.averageCost"), t("columns.costBasis")];

  return (
    <section className={clsx(ui["panel"], summaryStyles["summary"])} aria-hidden="true">
      <div className={summaryStyles["header"]}>
        <span className={clsx(accountStyles["account-logo"], ui["skeleton"])} />
        <span className={clsx(summaryStyles["meta"], ui["skeleton"])}>Global equity ETF · IE00B0000000</span>
      </div>
      <div className={summaryStyles["balance-row"]}>
        <strong className={summaryStyles["balance"]}>
          <span className={ui["skeleton"]}>€0,000.00</span>
        </strong>
      </div>
      <p className={summaryStyles["status"]}>
        <span className={ui["skeleton"]}>{t("closingPrice", {
          date: "23 Nov 2026"
        })}</span>
      </p>
      <dl className={figureStyles["figures"]}>
        {rows.map(label => (
          <div key={label} className={figureStyles["figure"]}>
            <dt><span className={ui["skeleton"]}>{label}</span></dt>
            <dd><span className={ui["skeleton"]}>€0,000.00</span></dd>
          </div>
        ))}
        <div className={figureStyles["figure"]}>
          <dt><span className={ui["skeleton"]}>{t("columns.gain")}</span></dt>
          <dd>
            <span className={ui["skeleton"]}>+€000.00</span>
            <small className={ui["skeleton"]}>+0.00%</small>
          </dd>
        </div>
      </dl>
    </section>
  );
}
