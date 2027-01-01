"use client";

import ui from "../../../components/ui/primitives.module.css";

import { clsx } from "clsx";
import Link from "next/link";
import { useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import styles from "./transactions-panel.module.css";
import { ArrowDownToLine, ArrowRight, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { Empty } from "@/components/ui/empty-state";
import { TransactionRuleProvider } from "./transaction-rule-provider";
import { NoMatchingTransactions } from "./no-matching-transactions";
import { TransactionList, TransactionListSkeleton } from "@/features/transactions/components/transaction-list";
import { ManualTransactionDialog } from "@/features/transactions/components/manual-transaction-dialog";
import { activeAccounts, bookableManualAccounts, useAccounts } from "@/features/accounts/queries";
import { ImportFileDialog } from "@/features/imports/components/import-file-dialog";
import { useFileDropTarget } from "@/features/imports/components/file-drop-area";
import { setAccountFilter, setCategoryFilter, setTypeFilter, setPage, setSearch, useAccountFilter, useCategoryFilter, useTypeFilter, useAllTransactionsHref, useSearchFilter } from "@/client/use-app-url";
import { Select } from "@/components/ui/select";
import { anyCategory, CategoryPicker, type CategoryPickerValue } from "@/features/categorization/components/category-picker";
import { useSearchDraft } from "@/features/transactions/use-search-draft";
import { transactionPageSize } from "@/lib/pagination";
import { areaProps, valueMask } from "@/components/ui/result-presentation";
import { AreaPlaceholder } from "@/components/ui/area-placeholder";
import { mapArea, pendingTogether, type Area, type AreaResult } from "@/components/ui/use-area-result";
import type { Account } from "@/features/accounts/types";
import type { Category } from "@/features/categorization/types";
import { transactionTypes } from "@/lib/transaction-types";
import type { TransactionPage } from "@/features/transactions/types";
import { SectionHeading } from "@/components/ui/section-heading";
import { ActionMenu, MenuItem } from "@/components/ui/action-menu";
import { useTranslations } from "next-intl";

type Props = {
  categories: Area<Category[]>;
  list: Area<TransactionPage>;
  /** Replaces the empty state, such as for a selected sync run without listed transactions. */
  emptyState?: ReactNode;
  /** The page shown, after correcting a page past the last one. */
  page: number;
} & ({
  view: "overview";
  /** Replaces "Recent transactions" when the excerpt covers a narrower selection, such as the insights' range. */
  title?: string;
  /** The whole list this excerpt continues; all months in the current currency by default. */
  viewAllHref?: string;
  /** A control before the link to the whole list, such as one widening a narrowed excerpt again. */
  action?: ReactNode;
} | {
  view: "transactions";
  /** The period selection, in its own row below the section heading. */
  periodControls: ReactNode;
  /** A selected sync run, shown between the section heading and the list. */
  scope?: ReactNode;
  /** Accounts offered as a filter. */
  filterAccounts: Area<Account[]>;
} | {
  view: "account";
  /** The transactions view filtered to this account, which offers search and category filters. */
  filterHref: string;
  /** The account a dropped file is imported into; null when the account accepts no import. */
  importAccountId: string | null;
});

const recentTransactions = 10;

// The URL filter uses "" for all categories and "uncategorized" for transactions without one.
function categoryPickerValue(filter: string): CategoryPickerValue {
  if (filter === "") {
    return anyCategory;
  }

  return filter === "uncategorized" ? null : filter;
}

function categoryFilterValue(value: CategoryPickerValue) {
  if (value === anyCategory) {
    return "";
  }

  return value ?? "uncategorized";
}

export function TransactionsPanel(props: Props) {
  const {
    categories,
    emptyState,
    list,
    page,
    view
  } = props;
  const t = useTranslations("transactions.panel");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [entryOpen, setEntryOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const allTransactionsHref = useAllTransactionsHref();
  const manualAccounts = bookableManualAccounts(activeAccounts(useAccounts().data ?? []));
  // An account that accepts no import (brokerage, archived) offers no drop target on its transaction table.
  const drop = useFileDropTarget(props.view === "account" ? props.importAccountId : null, props.view === "account" && props.importAccountId === null);
  const viewedAccountId = useAccountFilter();

  return (
    <>
      {props.view === "transactions" && (
        <SectionHeading
          count={mapArea(list, data => data.transactionCount)}
          headingRef={headingRef}
          title={t("title")}
        >
          {manualAccounts.length > 0 && (
            <button className={clsx(ui["button"], ui["phone-hidden"])} onClick={() => setEntryOpen(true)}>
              <Plus size={15} />
              {t("add")}
            </button>
          )}
          <button className={clsx(ui["button"], ui["phone-hidden"])} onClick={() => setImportOpen(true)}>
            <ArrowDownToLine size={15} />
            {t("import")}
          </button>
          <ActionMenu label={t("actions")} appearance="button" phoneOnly>
            {manualAccounts.length > 0 && (
              <MenuItem icon={<Plus size={15} aria-hidden="true" />} onSelect={() => setEntryOpen(true)}>
                {t("add")}
              </MenuItem>
            )}
            <MenuItem icon={<ArrowDownToLine size={15} aria-hidden="true" />} onSelect={() => setImportOpen(true)}>
              {t("import")}
            </MenuItem>
          </ActionMenu>
        </SectionHeading>
      )}
      {props.view === "transactions" && props.periodControls}
      {props.view === "transactions" && props.scope}
      <section className={clsx(ui["panel"], styles["transaction-panel"], props.view === "transactions" && styles["below-heading"], drop.className)} {...drop.handlers} aria-label={props.view === "transactions" ? t("title") : undefined}>
        {props.view !== "transactions" && (
          <div className={styles["card-heading"]}>
            <h2 ref={headingRef} tabIndex={-1}>{props.view === "overview" ? props.title ?? t("recent") : t("title")}</h2>
            {props.view === "overview" && (
              <div className={styles["heading-actions"]}>
                {props.action}
                {/* The overview lists the latest bookings of every month, so the full list continues them over all months. */}
                <Link className={ui["text-button"]} href={props.viewAllHref ?? allTransactionsHref}>
                  {t("viewAll")} <ArrowRight size={15} />
                </Link>
              </div>
            )}
            {props.view === "account" && (
              <Link className={ui["text-button"]} href={props.filterHref}>
                <SlidersHorizontal size={14} />
                {t("searchAndFilter")}
              </Link>
            )}
          </div>
        )}
        {props.view === "transactions" && <TransactionFilters categories={categories.data ?? []} filterAccounts={props.filterAccounts.data ?? []} />}
        <TransactionRuleProvider fallbackFocus={headingRef}>
          {list.status === "pending" || categories.status === "pending" ? (
            <AreaPlaceholder area={pendingTogether(list, categories)} failureTitle={t("loadFailed")}>
              {view === "overview" ? <TransactionListSkeleton rows={recentTransactions} viewedAccountId={viewedAccountId} /> : <TransactionPageSkeleton viewedAccountId={viewedAccountId} />}
            </AreaPlaceholder>
          ) : (
            <TransactionPages
              categories={categories.data}
              emptyState={emptyState}
              headingRef={headingRef}
              list={list}
              page={page}
              view={view}
            />
          )}
        </TransactionRuleProvider>
        {importOpen && <ImportFileDialog close={() => setImportOpen(false)} />}
        {entryOpen && <ManualTransactionDialog accounts={manualAccounts} close={() => setEntryOpen(false)} />}
      </section>
    </>
  );
}

function TransactionPages({
  categories,
  emptyState,
  headingRef,
  list,
  page,
  view
}: Pick<Props, "emptyState" | "page" | "view"> & {
  categories: Category[];
  headingRef: RefObject<HTMLHeadingElement | null>;
  list: AreaResult<TransactionPage>;
}) {
  const t = useTranslations("transactions.panel");
  // The same account selection the server lists by: an account's page or the account filter.
  const viewedAccountId = useAccountFilter();
  const {
    hasTransactions,
    transactionCount,
    transactions
  } = list.data;
  const visibleTransactions = view === "overview" ? transactions.slice(0, recentTransactions) : transactions;

  // An empty page with matches elsewhere is a page past the end, which the list view corrects; it is not an empty history.
  const noMatches = transactionCount === 0;
  const firstUse = <Empty title={t("emptyTitle")}>{t("empty")}</Empty>;

  // The new page starts at the list's heading, which also keeps focus when the pressed button becomes disabled on the first or last page.
  function showPage(next: number) {
    setPage(next);
    headingRef.current?.scrollIntoView({
      block: "start"
    });
    headingRef.current?.focus({
      preventScroll: true
    });
  }

  return (
    <>
      <div {...areaProps(list.status)}>
        {visibleTransactions.length ? (
          <TransactionList
            categories={categories}
            viewedAccountId={viewedAccountId}
            transactions={visibleTransactions}
          />
        ) : noMatches && (emptyState ?? (hasTransactions ? <NoMatchingTransactions headingRef={headingRef} view={view} /> : firstUse))}
      </div>
      {view !== "overview" && <TransactionPagination list={list} page={page} onPage={showPage} />}
    </>
  );
}

/** Moves between pages of a list with more matches than one page holds; a shorter list shows none. */
export function TransactionPagination({
  list,
  page,
  onPage
}: {
  list: AreaResult<TransactionPage>;
  page: number;
  onPage: (page: number) => void;
}) {
  const t = useTranslations("transactions.panel");
  const { transactionCount } = list.data;

  if (transactionCount <= transactionPageSize) {
    return null;
  }

  return (
    <div className={styles["pagination"]}>
      <span className={valueMask(list.status)}>
        {t("range", {
          first: (page - 1) * transactionPageSize + 1,
          last: Math.min(page * transactionPageSize, transactionCount),
          total: transactionCount
        })}
      </span>
      <button className={clsx(styles["button"], ui["small"])} disabled={page === 1} onClick={() => onPage(page - 1)}>
        {t("previous")}
      </button>
      <button className={clsx(styles["button"], ui["small"])} disabled={page * transactionPageSize >= transactionCount} onClick={() => onPage(page + 1)}>
        {t("next")}
      </button>
    </div>
  );
}

// Takes the place of a full page and its pagination; a period with fewer transactions ends earlier.
function TransactionPageSkeleton({ viewedAccountId }: {
  viewedAccountId: string
}) {
  const t = useTranslations("transactions.panel");

  return (
    <>
      <TransactionListSkeleton rows={transactionPageSize} viewedAccountId={viewedAccountId} />
      <div className={styles["pagination"]}>
        <span className={ui["skeleton"]}>1–50 of 120</span>
        <button className={clsx(styles["button"], ui["small"], ui["skeleton"])} type="button" disabled>{t("previous")}</button>
        <button className={clsx(styles["button"], ui["small"], ui["skeleton"])} type="button" disabled>{t("next")}</button>
      </div>
    </>
  );
}

// Until categories and accounts load, the filters offer only "All" and keep the selection from the URL.
function TransactionFilters({
  categories,
  filterAccounts
}: {
  categories: Category[];
  filterAccounts: Account[];
}) {
  const t = useTranslations("transactions");
  const accountFilter = useAccountFilter();
  const categoryFilter = useCategoryFilter();
  const typeFilter = useTypeFilter();

  return (
    <div className={styles["filters"]}>
      <TransactionSearch />
      <Select
        aria-label={t("filters.account")}
        value={accountFilter}
        onChange={event => setAccountFilter(event.target.value)}
      >
        <option value="">{t("filters.allAccounts")}</option>
        {filterAccounts.map(account => (
          <option key={account.id} value={account.id}>
            {account.name}
          </option>
        ))}
      </Select>
      <Select aria-label={t("filters.type")} value={typeFilter} onChange={event => setTypeFilter(event.target.value)}>
        <option value="">{t("filters.allTypes")}</option>
        {transactionTypes.map(type => <option key={type} value={type}>{t(`types.${type}`)}</option>)}
      </Select>
      <CategoryPicker
        className={styles["category-filter"]}
        size="compact"
        aria-label={t("filters.category")}
        categories={categories}
        value={categoryPickerValue(categoryFilter)}
        includeAll
        includeUncategorized
        onChange={value => setCategoryFilter(categoryFilterValue(value))}
      />
    </div>
  );
}

// Keystrokes change only this field's draft; the list follows once the committed search reaches the URL.
function TransactionSearch() {
  const t = useTranslations("transactions.filters");
  const [searchDraft, setSearchDraft] = useSearchDraft(useSearchFilter(), setSearch);
  const input = useRef<HTMLInputElement>(null);

  // Pointer presses on the field's padding or magnifier focus the input, as its label did.
  function focusInput(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element) || !event.target.closest("button, input")) {
      input.current?.focus();
    }
  }

  return (
    // A plain wrapper, since the clear button must not sit inside the input's label; the input has its own accessible name.
    <div className={styles["search-field"]} onClick={focusInput}>
      <Search size={16} aria-hidden="true" />
      <input
        ref={input}
        aria-label={t("search")}
        placeholder={t("searchPlaceholder")}
        value={searchDraft}
        onChange={event => setSearchDraft(event.target.value)}
      />
      {searchDraft && (
        <button
          type="button"
          className={styles["clear-search"]}
          aria-label={t("clearSearch")}
          onClick={() => {
            setSearchDraft("");
            input.current?.focus();
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
