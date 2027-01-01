"use client";

import ui from "../../../components/ui/primitives.module.css";

import { clsx } from "clsx";
import { useState } from "react";
import { Undo2 } from "lucide-react";
import { Temporal } from "temporal-polyfill";
import styles from "./managed-list.module.css";
import { toFailure } from "@/client/api";
import { useLocale } from "@/client/locale-provider";
import { FormError } from "@/components/ui/form-error";
import { useDisplayTimeZone } from "@/components/ui/use-display-time-zone";
import { useFileImports, useUndoImport } from "@/features/imports/file-imports";
import { keptReasons, type FileImport, type KeptBookings, type UndoneImport } from "@/features/imports/undo-results";
import { describeDate } from "@/lib/date-format";
import { useTranslations } from "next-intl";

type Translator = ReturnType<typeof useTranslations<"imports.history">>;

/** The bookings undoing keeps, with their reasons; empty when it keeps none. */
function keptText(kept: KeptBookings, t: Translator) {
  const reasons = keptReasons.flatMap(reason => kept[reason] ? [t(`reasons.${reason}`, {
    count: kept[reason]
  })] : []);

  return reasons.length > 0 ? t("kept", {
    reasons: reasons.join(", ")
  }) : "";
}

/** Earlier file imports, each of which can be undone as a whole. */
export function FileImportList({ disabled }: {
  disabled: boolean;
}) {
  const t = useTranslations("imports.history");
  const imports = useFileImports();
  const [undone, setUndone] = useState<UndoneImport | null>(null);
  const listed = imports.data ?? [];

  if (listed.length === 0 && !undone && !imports.error) {
    return null;
  }

  return (
    <section className={clsx(ui["panel"], styles["section"])} aria-labelledby="import-history">
      <h2 id="import-history">{t("heading")}</h2>
      <p role="status" className={ui["form-hint"]}>
        {undone ? [t("undone", {
          count: undone.removed
        }), keptText(undone.kept, t)].filter(Boolean).join(" ") : t("hint")}
      </p>
      <FormError failure={imports.error ? toFailure(imports.error) : null} />
      <ul className={styles["list"]}>
        {listed.map(item => (
          <FileImportItem
            key={item.id}
            item={item}
            disabled={disabled}
            onUndone={setUndone}
          />
        ))}
      </ul>
    </section>
  );
}

function FileImportItem({
  item,
  disabled,
  onUndone
}: {
  item: FileImport;
  disabled: boolean;
  onUndone: (result: UndoneImport) => void;
}) {
  const t = useTranslations("imports.history");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const undo = useUndoImport();
  const [confirming, setConfirming] = useState(false);
  const kept = keptText(item.kept, t);
  const date = describeDate(Temporal.Instant.from(item.imported_at).toZonedDateTimeISO(timeZone).toPlainDate(), locale).label;

  return (
    <li className={styles["item"]}>
      <div className={styles["details"]}>
        <strong>{item.file_name}</strong>
        <span>{[date, item.accounts.join(", ")].join(" · ")}</span>
        <span>{confirming ? [t("confirmHint"), kept].filter(Boolean).join(" ") : [t("removable", {
          count: item.removable
        }), kept].filter(Boolean).join(" ")}</span>
      </div>
      <div className={clsx(ui["button-group"], styles["actions"])}>
        {confirming ? (
          <>
            <button
              type="button"
              className={clsx(ui["button"], ui["small"], styles["danger"])}
              disabled={disabled || undo.isPending}
              onClick={() => undo.mutate(item.id, {
                onSuccess: result => {
                  setConfirming(false);
                  onUndone(result);
                }
              })}
            >
              {t("confirm", {
                count: item.removable
              })}
            </button>
            <button
              type="button"
              className={clsx(ui["button"], ui["small"])}
              disabled={undo.isPending}
              onClick={() => setConfirming(false)}
            >
              {t("cancel")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className={clsx(ui["button"], ui["small"])}
            disabled={disabled || item.removable === 0}
            aria-label={t("undoFile", {
              name: item.file_name
            })}
            onClick={() => setConfirming(true)}
          >
            <Undo2 size={14} aria-hidden="true" />
            {t("undo")}
          </button>
        )}
      </div>
      <FormError failure={undo.error ? toFailure(undo.error) : null} />
    </li>
  );
}
