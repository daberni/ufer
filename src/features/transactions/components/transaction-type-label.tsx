import styles from "./transaction-type-label.module.css";
import type { TransactionType } from "@/lib/transaction-types";
import { typeIcons } from "./transaction-type";
import { useTranslations } from "next-intl";

/** A type shown in place of a category, with its icon, lined up with the category selects of other rows. */
export function TransactionTypeLabel({ type }: {
  type: TransactionType
}) {
  const t = useTranslations("transactions.types");
  const Icon = typeIcons[type];

  return (
    <span className={styles["label"]}>
      <Icon className={styles["icon"]} aria-hidden="true" strokeWidth={2.2} />
      {t(type)}
    </span>
  );
}
