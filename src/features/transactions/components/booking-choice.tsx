import { Temporal } from "temporal-polyfill";
import { useLocale } from "@/client/locale-provider";
import { describeDate } from "@/lib/date-format";
import { signedMoney } from "@/lib/money";
import type { TransferBooking } from "@/features/transactions/types";
import styles from "./transaction-type.module.css";

/** A booking offered as a radio choice: its account and amount, then its date and texts. */
export function BookingChoice({ booking, note }: {
  booking: Pick<TransferBooking, "account_name" | "date" | "amount_minor" | "currency" | "counterparty" | "description">;
  /** A state worth knowing before choosing the booking, such as that it is excluded. */
  note?: string;
}) {
  const locale = useLocale();
  const date = describeDate(Temporal.PlainDate.from(booking.date), locale).label;
  const details = [date, booking.counterparty, booking.description].filter(Boolean).join(" · ");

  return (
    <span className={styles["choice-body"]}>
      <span className={styles["choice-head"]}>
        <span className={styles["choice-title"]}>{booking.account_name}</span>
        <span className={styles["choice-amount"]}>{signedMoney(booking.amount_minor, booking.currency, locale)}</span>
      </span>
      <span className={styles["choice-text"]}>{details}</span>
      {note && <span className={styles["choice-meta"]}>{note}</span>}
    </span>
  );
}
