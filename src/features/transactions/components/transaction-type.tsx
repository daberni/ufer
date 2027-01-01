import styles from "./transfer-route.module.css";

import { ArrowDown, ArrowDownLeft, ArrowUpRight, ArrowLeftRight, CircleEqual, Flag, TrendingDown, TrendingUp } from "lucide-react";
import { clsx } from "clsx";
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

/** A linked transfer as its source account above its target account, joined by a downward arrow, the same on both accounts' rows. */
export function TransferRoute({ from, to }: {
  from: string;
  to: string;
}) {
  const t = useTranslations("transactions.transfer");

  // The names stay aligned with a small arrow line between them; each is cut off on its own and shows the full name as a tooltip.
  return (
    <span className={styles["route"]}>
      <AccountName name={from} className={styles["from"]} />
      <span className={styles["arrow"]}>
        <span className={ui["visually-hidden"]}>{` ${t("routeTo")} `}</span>
        <ArrowDown size={12} aria-hidden="true" />
      </span>
      <AccountName name={to} className={styles["to"]} />
    </span>
  );
}

/** An account name cut off with an ellipsis where its column is too narrow, with the full name as a tooltip. */
export function AccountName({ name, className }: {
  name: string;
  className?: string;
}) {
  return (
    <Tooltip text={name} describes={false} onlyWhenTruncated>
      {trigger => <span {...trigger} className={clsx(styles["name"], className)}>{name}</span>}
    </Tooltip>
  );
}

const typeIcons: Record<TransactionType, typeof Flag> = {
  income: ArrowDownLeft,
  expense: ArrowUpRight,
  transfer: ArrowLeftRight,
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
