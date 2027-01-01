import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight, CircleEqual, Flag, TrendingDown, TrendingUp } from "lucide-react";
import { useTranslations } from "next-intl";
import ui from "../../../components/ui/primitives.module.css";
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

/** A linked transfer as "from → to", the same on both accounts' rows. */
export function TransferRoute({ from, to }: {
  from: string;
  to: string;
}) {
  const t = useTranslations("transactions.transfer");

  return (
    <>
      {from}
      {" "}
      <span className={ui["visually-hidden"]}>{t("routeTo")}</span>
      {/* A text arrow and a no-break space keep the arrow with the target account when the names wrap. */}
      <span aria-hidden="true">{"→\u00a0"}</span>
      {to}
    </>
  );
}

export const typeIcons: Record<TransactionType, typeof Flag> = {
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
