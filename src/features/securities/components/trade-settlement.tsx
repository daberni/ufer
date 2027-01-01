"use client";

import ui from "../../../components/ui/primitives.module.css";
import choices from "../../transactions/components/transaction-type.module.css";
import styles from "./booking-trade.module.css";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { clsx } from "clsx";
import { Link2 } from "lucide-react";
import { toFailure } from "@/client/api";
import { FormError } from "@/components/ui/form-error";
import { BookingChoice } from "@/features/transactions/components/booking-choice";
import type { BookingTrade, Transaction } from "@/features/transactions/types";
import { useLinkSettlement, useUnlinkSettlement } from "../mutations";
import { useSettlementCandidates } from "../queries";

type StepProps = {
  trade: BookingTrade;
  close: () => void;
  cancel: () => void;
};

/** Replaces a trade's own cash entry with an existing booking of the same payment. */
export function LinkSettlement({ transaction, trade, close, cancel }: StepProps & {
  transaction: Transaction;
}) {
  const t = useTranslations("securities.bookingTrade");
  const candidates = useSettlementCandidates(trade.account_id, trade.date, transaction.amount_minor);
  const link = useLinkSettlement();
  const hintId = useId();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const bookings = candidates.data ?? [];
  // The closest booking is preselected, so a single match needs no extra click.
  const bookingId = chosenId ?? bookings[0]?.id;

  return (
    <form
      className={ui["form"]}
      onSubmit={event => {
        event.preventDefault();

        if (bookingId) {
          link.mutate({
            tradeId: trade.id,
            transactionId: bookingId
          }, {
            onSuccess: close
          });
        }
      }}
    >
      <h3 className={styles["section-title"]}>{t("linkTitle")}</h3>
      {candidates.isPending && <p className={ui["form-hint"]} role="status">{t("loadingBookings")}</p>}
      {candidates.isSuccess && !bookings.length && <p className={ui["form-hint"]}>{t("noBookings")}</p>}
      {bookings.length > 0 && (
        <fieldset className={choices["choices"]} aria-label={t("linkTitle")} aria-describedby={hintId}>
          <p id={hintId} className={choices["choices-hint"]}>{t("linkHint")}</p>
          {bookings.map(booking => (
            <label key={booking.id} className={choices["choice"]}>
              <input
                type="radio"
                name="booking"
                value={booking.id}
                checked={booking.id === bookingId}
                onChange={() => setChosenId(booking.id)}
              />
              <BookingChoice booking={booking} note={booking.hidden ? t("excludedBooking") : undefined} />
            </label>
          ))}
        </fieldset>
      )}
      <FormError failure={candidates.error ?? link.error ? toFailure(candidates.error ?? link.error) : null} />
      <div className={ui["form-actions"]}>
        <button
          type="button"
          className={ui["button"]}
          onClick={cancel}
          disabled={link.isPending}
        >{t("back")}</button>
        <button className={clsx(ui["button"], ui["primary"])} disabled={link.isPending || !bookingId}>
          <Link2 size={15} aria-hidden="true" />
          {t("link")}
        </button>
      </div>
    </form>
  );
}

/** Releases the linked booking of a trade on a manual account; the trade keeps a cash entry of its own. */
export function UnlinkSettlement({
  trade,
  close,
  cancel
}: StepProps) {
  const t = useTranslations("securities.bookingTrade");
  const unlink = useUnlinkSettlement();

  return (
    <div className={ui["form"]}>
      <h3 className={styles["section-title"]}>{t("unlinkBookingQuestion")}</h3>
      <ul className={styles["consequences"]}>
        <li>{t("bookingStays")}</li>
        <li>{t("entryRestored")}</li>
      </ul>
      <FormError failure={unlink.error ? toFailure(unlink.error) : null} />
      <div className={ui["form-actions"]}>
        <button
          type="button"
          className={ui["button"]}
          onClick={cancel}
          disabled={unlink.isPending}
        >{t("back")}</button>
        <button
          type="button"
          className={ui["danger-button"]}
          disabled={unlink.isPending}
          onClick={() => unlink.mutate(trade.id, {
            onSuccess: close
          })}
        >
          {t("unlinkBooking")}
        </button>
      </div>
    </div>
  );
}
