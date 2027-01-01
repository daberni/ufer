"use client";

import ui from "../../../components/ui/primitives.module.css";

import { clsx } from "clsx";
import styles from "./transaction-list.module.css";
import { useState } from "react";
import { DateValue } from "@/components/ui/date-value";
import { money, signedMoney } from "@/lib/money";
import { TransactionCategory, TransactionCategorySkeleton } from "@/features/transactions/components/transaction-category";
import { AccountName, TransactionTypeIcon, TransferDirection, TransferRoute, transferPair } from "@/features/transactions/components/transaction-type";
import { formatQuantity } from "@/features/securities/components/holding-format";
import { TransactionEditDialog } from "@/features/transactions/components/transaction-edit-dialog";
import { SplitTag } from "@/features/transactions/components/transaction-split";
import type { Category } from "@/features/categorization/types";
import type { Transaction } from "@/features/transactions/types";
import { useLocale } from "@/client/locale-provider";
import { Tooltip } from "@/components/ui/tooltip";
import { useTranslations } from "next-intl";
import { countedTransactionTypes } from "@/lib/transaction-types";

type Props = {
  categories: Category[];
  /** The account whose bookings the list shows, on its page or through the account filter; empty for a list spanning accounts. A list of one account shows linked transfers as that account's own leg and the category in place of the account name, which every row would repeat. */
  viewedAccountId: string;
  transactions: Transaction[];
};

// Phones show each table row as a card; the explicit roles keep the table semantics that WebKit drops from table elements whose display changes.
function TableHeader({ singleAccount }: {
  singleAccount: boolean
}) {
  const t = useTranslations("transactions.list");

  return (
    <>
      <colgroup>
        <col />
        {!singleAccount && <col className={styles["category-column"]} />}
        <col className={singleAccount ? styles["category-account-column"] : styles["account-column"]} />
        <col className={styles["date-column"]} />
        <col className={styles["amount-column"]} />
      </colgroup>
      <thead role="rowgroup" className={clsx(styles["header"], ui["visually-hidden-mobile"])}>
        <tr role="row">
          <th role="columnheader" scope="col">{t("columns.payee")}</th>
          {!singleAccount && <th role="columnheader" scope="col">{t("columns.category")}</th>}
          <th role="columnheader" scope="col">{t(singleAccount ? "columns.categoryAccount" : "columns.account")}</th>
          <th role="columnheader" scope="col" className={styles["date-heading"]}>{t("columns.date")}</th>
          <th role="columnheader" scope="col" className={styles["amount-heading"]}>{t("columns.amount")}</th>
        </tr>
      </thead>
    </>
  );
}

/** The original amount of a foreign-currency booking, formatted; the direction is already shown by the booked amount. */
function originalAmount(transaction: Transaction, locale: string) {
  const instructed = transaction.instructed_amount_minor;
  const currency = transaction.instructed_currency;

  if (instructed === null || !currency || currency === transaction.currency) {
    return null;
  }

  return money(Math.abs(instructed), currency, locale);
}

function TransactionRow({
  categories,
  viewedAccountId,
  transaction
}: {
  categories: Category[];
  viewedAccountId: string;
  transaction: Transaction;
}) {
  const locale = useLocale();
  const t = useTranslations("transactions");
  const [editing, setEditing] = useState(false);
  const pair = transferPair(transaction);
  const singleAccount = viewedAccountId !== "";
  // Across accounts a linked pair is one row moving money between the user's own accounts, so its amount carries no sign or colour; a list of one account shows its leg with that account's sign and currency.
  const neutral = pair !== null && !singleAccount;
  const incoming = !neutral && transaction.amount_minor > 0;
  const arriving = neutral && pair.to.currency !== pair.from.currency ? money(Math.abs(pair.to.amount_minor), pair.to.currency, locale) : null;
  const route = pair && <TransferRoute from={pair.from.account_name} to={pair.to.account_name} />;
  const original = originalAmount(transaction, locale);
  const trade = transaction.trade;
  // A trade's cash side leads with the trade itself; its own entry names the brokerage account below, a linked bank booking keeps its bank text there.
  const tradeTitle = trade && t("list.trade", {
    side: trade.side,
    quantity: formatQuantity(trade.quantity_micros, locale),
    security: trade.security_name
  });
  const tradeDetail = trade && (trade.entry_owned ? trade.account_name : transaction.counterparty || transaction.description);
  const subject = tradeTitle || transaction.counterparty || transaction.description || t(`types.${transaction.type}`);
  const detail = (trade ? tradeDetail : transaction.description) ?? "";
  // Without a payee the description is already the title, so it is not repeated below.
  const showsDescription = trade ? Boolean(tradeDetail) : Boolean(transaction.counterparty) || !transaction.description;
  const transfer = transaction.type === "transfer";
  // Transfers, balance entries and trade legs never count in reports, so the list shows no category for them; the edit dialog still has it.
  const categorized = countedTransactionTypes.includes(transaction.type);
  const picker = categorized ? <TransactionCategory categories={categories} transaction={transaction} /> : null;
  const date = <span className={styles["account-date"]}><DateValue value={transaction.date} /></span>;
  const category = transaction.split ? <SplitTag transaction={transaction} split={transaction.split} /> : picker;

  // A trade or balance entry in a list of one account has neither a route nor a category, so its date stands beside the icon.
  const iconOnly = singleAccount && !transfer && category === null;

  return (
    <tr role="row" className={clsx(styles["row"], transaction.hidden && styles["hidden"])}>
      <th role="rowheader" scope="row" className={styles["payee"]}>
        <div className={clsx(styles["transaction-name"], !showsDescription && styles["title-only"])}>
          <strong className={styles["name"]}>
            <button
              className={styles["edit-transaction"]}
              type="button"
              onClick={() => setEditing(true)}
              aria-label={t("list.edit", {
                subject
              })}
            >
              <Tooltip text={subject} describes={false} onlyWhenTruncated>
                {trigger => <span {...trigger} className={styles["name-preview"]}>{subject}</span>}
              </Tooltip>
            </button>
          </strong>
          {showsDescription ? (
            <Tooltip text={detail} describes={false} onlyWhenTruncated>
              {trigger => <span {...trigger} className={styles["description"]}>{detail || t("list.noDescription")}</span>}
            </Tooltip>
          ) : (
            <>
              <span className={clsx(styles["name-spacer"], styles["spacer"])} aria-hidden="true">&nbsp;</span>
              <span className={clsx(styles["description"], styles["spacer"])} aria-hidden="true">&nbsp;</span>
            </>
          )}
        </div>
        {editing && <TransactionEditDialog transaction={transaction} close={() => setEditing(false)} />}
      </th>
      {!singleAccount && <td role="cell" className={styles["category"]}>{category}</td>}
      <td role="cell" className={styles["account"]}>
        <div className={styles["account-with-type"]}>
          <span className={clsx(styles["transaction-icon"], incoming && styles["incoming"])}><TransactionTypeIcon type={transaction.type} /></span>
          <div className={styles["account-lines"]}>
            {route ?? (!singleAccount && <AccountName name={transaction.account_name} />)}
            {transfer && !route && <span className={styles["counterpart"]}><TransferDirection transaction={transaction} /></span>}
            {singleAccount && category && <div className={styles["folded-category"]}>{category}</div>}
            {iconOnly && date}
          </div>
        </div>
        {!iconOnly && date}
      </td>
      <td role="cell" className={styles["date"]}>
        <DateValue value={transaction.date} />
      </td>
      <td role="cell" className={clsx(styles["amount"], incoming && ui["positive"])}>
        {neutral ? money(Math.abs(pair.from.amount_minor), pair.from.currency, locale) : signedMoney(transaction.amount_minor, transaction.currency, locale)}
        {arriving && (
          <span className={styles["original-amount"]}>{t("list.arrivingAmount", {
            amount: arriving
          })}</span>
        )}
        {!neutral && original && (
          <span className={styles["original-amount"]}>{t("list.originalAmount", {
            amount: original
          })}</span>
        )}
        {transaction.hidden && <span className={styles["hidden-tag"]}>{t("list.hidden")}</span>}
      </td>
    </tr>
  );
}

export function TransactionList({
  categories,
  viewedAccountId,
  transactions
}: Props) {
  const t = useTranslations("transactions.list");

  return (
    <div className={styles["table-scroll"]}>
      <table role="table" className={styles["table"]} aria-label={t("label")}>
        <TableHeader singleAccount={viewedAccountId !== ""} />
        <tbody role="rowgroup">
          {transactions.map(transaction => (
            <TransactionRow
              key={transaction.id}
              categories={categories}
              viewedAccountId={viewedAccountId}
              transaction={transaction}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Payees and descriptions of different lengths give the skeleton rows a natural outline; the long ones wrap like typical descriptions.
const skeletonPayees = ["Grocery market", "Monthly rent payment", "Coffee shop", "Salary", "Public transport pass"];
const skeletonDescriptions = ["Debit card purchase", "Standing order, reference 2025-01 rent", "Card payment", "Monthly salary payment from employer", "Direct debit"];

/** The list's rows with placeholder content, for a list whose first results are loading. */
export function TransactionListSkeleton({ rows, singleAccount }: {
  rows: number;
  singleAccount: boolean
}) {
  const placeholders = Array.from({
    length: rows
  }, (_, index) => ({
    payee: skeletonPayees[index % skeletonPayees.length],
    description: skeletonDescriptions[index % skeletonDescriptions.length]
  }));

  return (
    <div className={styles["table-scroll"]}>
      <table className={styles["table"]}>
        <TableHeader singleAccount={singleAccount} />
        <tbody>
          {placeholders.map((placeholder, index) => (
            <tr key={index} className={styles["row"]}>
              <th scope="row" className={styles["payee"]}>
                <div className={styles["transaction-name"]}>
                  <strong className={styles["name"]}>
                    <span className={ui["skeleton"]}>{placeholder.payee}</span>
                  </strong>
                  <span className={styles["description"]}>
                    <span className={ui["skeleton"]}>{placeholder.description}</span>
                  </span>
                </div>
              </th>
              {!singleAccount && (
                <td className={styles["category"]}>
                  <TransactionCategorySkeleton />
                </td>
              )}
              <td className={styles["account"]}>
                <div className={styles["account-with-type"]}>
                  <span className={clsx(styles["transaction-icon"], ui["skeleton"])} />
                  <div className={styles["account-lines"]}>
                    {singleAccount ? <TransactionCategorySkeleton /> : <span className={ui["skeleton"]}>Everyday account</span>}
                  </div>
                </div>
                <span className={styles["account-date"]}>
                  <span className={ui["skeleton"]}>16 Nov</span>
                </span>
              </td>
              <td className={styles["date"]}>
                <span className={ui["skeleton"]}>16 Nov</span>
              </td>
              <td className={styles["amount"]}>
                <span className={ui["skeleton"]}>€000.00</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
