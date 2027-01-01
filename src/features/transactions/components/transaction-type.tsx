import styles from "./transfer-route.module.css";

import { ArrowDownLeft, ArrowUpRight, CircleEqual, Flag, TrendingDown, TrendingUp } from "lucide-react";
import { TransferIcon } from "./transfer-icon";
import { useTranslations } from "next-intl";
import ui from "../../../components/ui/primitives.module.css";
import { Tooltip } from "@/components/ui/tooltip";
import type { TransactionType } from "@/lib/transaction-types";
import type { Transaction } from "@/features/transactions/types";

/** Where a transfer goes to or comes from, including an account not tracked in Ufer. */
export function TransferDirection({ transaction }: {
  transaction: Transaction
}) {
  const t = useTranslations("transactions.transfer");
  const account = transaction.counterpart?.account_name;
  const outgoing = transaction.amount_minor < 0;

  if (!account) {
    return outgoing ? t("toUntracked") : t("fromUntracked");
  }

  return outgoing ? t("to", {
    account
  }) : t("from", {
    account
  });
}

/** The two legs of a linked transfer in the direction the money moves; null for a booking without a linked counterpart. */
export function transferPair(transaction: Transaction) {
  const counterpart = transaction.counterpart;

  if (transaction.type !== "transfer" || !counterpart) {
    return null;
  }

  const own = {
    account_name: transaction.account_name,
    amount_minor: transaction.amount_minor,
    currency: transaction.currency
  };
  const other = {
    account_name: counterpart.account_name,
    amount_minor: counterpart.amount_minor,
    currency: counterpart.currency
  };

  return transaction.amount_minor < 0 ? {
    from: own,
    to: other
  } : {
    from: other,
    to: own
  };
}

/** A linked transfer as its source account above its target account, joined by the transfer icon, the same on both accounts' rows. */
export function TransferRoute({ from, to, namesType }: {
  from: string;
  to: string;
  /** True where the route stands in for the row's type icon, so its icon names the type. */
  namesType: boolean;
}) {
  const t = useTranslations("transactions");

  return (
    <span className={styles["route"]}>
      <TransferIcon
        className={styles["bracket"]}
        strokeWidth={1}
        role={namesType ? "img" : undefined}
        aria-label={namesType ? t("types.transfer") : undefined}
        aria-hidden={namesType ? undefined : true}
      />
      <span className={styles["from"]}><AccountName name={from} /></span>
      <span className={ui["visually-hidden"]}>{` ${t("transfer.routeTo")} `}</span>
      <span className={styles["to"]}><AccountName name={to} /></span>
    </span>
  );
}

/** An account name cut off with an ellipsis where its column is too narrow, with the full name as a tooltip. */
export function AccountName({ name }: {
  name: string;
}) {
  return (
    <Tooltip text={name} describes={false} onlyWhenTruncated>
      {trigger => <span {...trigger} className={styles["name"]}>{name}</span>}
    </Tooltip>
  );
}

const typeIcons: Record<TransactionType, typeof Flag> = {
  income: ArrowDownLeft,
  expense: ArrowUpRight,
  transfer: TransferIcon,
  opening_balance: Flag,
  adjustment: CircleEqual,
  buy: TrendingUp,
  sell: TrendingDown
};

/** The transaction's type, independent of its category and the sign of a refund. */
export function TransactionTypeIcon({ type }: {
  type: TransactionType
}) {
  const t = useTranslations("transactions.types");
  const Icon = typeIcons[type];

  return <Icon size={17} role="img" aria-label={t(type)}><title>{t(type)}</title></Icon>;
}
