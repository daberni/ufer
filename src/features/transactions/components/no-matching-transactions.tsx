"use client";

import ui from "../../../components/ui/primitives.module.css";

import type { RefObject } from "react";
import { Empty } from "@/components/ui/empty-state";
import { resetListFilters, selectPeriod, useViewQuery } from "@/client/use-app-url";
import { allMonthsPeriod } from "@/lib/period";
import { useTranslations } from "next-intl";

/** Why a list of existing transactions is empty, with ways to widen the transactions view's search, filters and period. */
export function NoMatchingTransactions({
  headingRef,
  view
}: {
  /** Receives focus once an action replaces this message with the widened list. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  view: "overview" | "transactions" | "account";
}) {
  const t = useTranslations("transactions.panel.noMatches");
  const query = useViewQuery();
  const widenable = view === "transactions";
  const filtered = widenable && Boolean(query.search || query.account || query.category || query.type);
  // The list's range is null when it already covers all months.
  const narrowed = widenable && query.range !== null;

  function widen(change: () => void) {
    change();
    headingRef.current?.focus();
  }

  return (
    <Empty
      title={filtered ? t("title") : t("periodTitle")}
      illustration={null}
      action={(filtered || narrowed) && (
        <div className={ui["button-group"]}>
          {filtered && <button type="button" className={ui["button"]} onClick={() => widen(resetListFilters)}>{t("resetFilters")}</button>}
          {narrowed && <button type="button" className={ui["button"]} onClick={() => widen(() => selectPeriod(allMonthsPeriod))}>{t("allPeriods")}</button>}
        </div>
      )}
    >
      {filtered ? t(narrowed ? "filteredInPeriod" : "filtered") : t("period")}
    </Empty>
  );
}
