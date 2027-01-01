"use client";

import ui from "./primitives.module.css";

import styles from "./dialog.module.css";
import { clsx } from "clsx";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { pushDialogEntry } from "@/client/dialog-history";

type Props = {
  title: string;
  /** A small line above the title. */
  eyebrow?: string;
  closeLabel?: string;
  /** A wider dialog for forms that lay their fields out in columns. */
  wide?: boolean;
  /** Called when the person dismisses the dialog; the opener then stops rendering it. */
  onClose: () => void;
  children: ReactNode;
};

/** Leaves the surrounding dialog for another view, such as a related record, after the same discard question as closing; returns whether it left. */
const LeaveDialog = createContext<(leave: () => void) => boolean>(leave => {
  leave();

  return true;
});

export function useLeaveDialog() {
  return useContext(LeaveDialog);
}

/** The named field values of every form inside the dialog; nested dialogs render into the body and are not included. */
function formValues(dialog: HTMLDialogElement) {
  const values = [...dialog.querySelectorAll("form")].flatMap(form => [...new FormData(form)].map(([name, value]) => {
    return [name, typeof value === "string" ? value : `${value.name}:${value.size}`];
  }));

  return JSON.stringify(values);
}

/**
 * A modal dialog that is open while it is mounted. It opens with showModal, restores focus to the element focused before it when it unmounts and closes
 * on its close button, Escape, Back and a press that starts and ends on the backdrop. When its forms' named fields differ from their values before the
 * first interaction, each of these asks before discarding them. It
 * renders into the document body, so a dialog opened from inside a form or another dialog does not nest its form in theirs.
 */
export function Dialog({
  title,
  eyebrow,
  closeLabel,
  wide = false,
  onClose,
  children
}: Props) {
  const t = useTranslations("common");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  const initialValues = useRef<string | null>(null);
  const discardQuestion = useRef("");
  const pressStartedOnBackdrop = useRef(false);
  const titleId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
    discardQuestion.current = t("discardChanges");
  });

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    let reopen = false;

    // Escape and Android's Back gesture cancel the native dialog; with changed input the dialog stays open unless the person discards it.
    function cancelled(event: Event) {
      event.preventDefault();
      reopen = !dismissed();
    }

    // A browser may close the dialog despite the prevented cancel; one kept open shows again. The event is queued, so one left over from a remount,
    // as in development's strict mode, arrives while the dialog is open again and is ignored.
    function closedByBrowser() {
      if (dialog?.open) {
        return;
      }

      if (reopen) {
        reopen = false;
        dialog?.showModal();
      } else {
        onCloseRef.current();
      }
    }

    dialog?.showModal();
    dialog?.addEventListener("cancel", cancelled);
    dialog?.addEventListener("close", closedByBrowser);

    const releaseEntry = pushDialogEntry(titleId, () => {
      dismissed();
    });

    return () => {
      releaseEntry();
      dialog?.removeEventListener("cancel", cancelled);
      dialog?.removeEventListener("close", closedByBrowser);

      if (dialog?.open) {
        dialog.close();
      }

      previous?.focus();
    };
  }, [titleId]);

  /** Closes the dialog, or runs `leave` instead, unless it holds changed input the person wants to keep; returns whether it left. */
  function dismissed(leave?: () => void) {
    const dialog = dialogRef.current;
    const changed = dialog !== null && initialValues.current !== null && formValues(dialog) !== initialValues.current;

    if (changed && !window.confirm(discardQuestion.current)) {
      return false;
    }

    (leave ?? onCloseRef.current)();

    return true;
  }

  function recordInitialValues() {
    if (initialValues.current === null && dialogRef.current) {
      initialValues.current = formValues(dialogRef.current);
    }
  }

  return createPortal((
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={clsx(styles["modal"], wide && styles["wide"])}
      // React events bubble through portals; a submit inside must not reach a form around the opener.
      onSubmit={event => event.stopPropagation()}
      // Values are recorded at the first press or key, before it changes anything, so values a form fills in after opening do not count as changes.
      onPointerDownCapture={recordInitialValues}
      onKeyDownCapture={recordInitialValues}
      onPointerDown={event => {
        pressStartedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={event => {
        // A text selection dragged out of a field ends on the backdrop too; only a press that also started there dismisses.
        if (pressStartedOnBackdrop.current && event.target === event.currentTarget) {
          dismissed();
        }

        pressStartedOnBackdrop.current = false;
      }}
    >
      <div className={styles["modal-content"]}>
        <div className={styles["modal-heading"]}>
          <div>
            {eyebrow && <span className={styles["eyebrow"]}>{eyebrow}</span>}
            <h2 id={titleId}>{title}</h2>
          </div>
          <button
            type="button"
            className={ui["icon-button"]}
            aria-label={closeLabel ?? t("closeDialog")}
            onClick={() => dismissed()}
          >
            <X size={20} />
          </button>
        </div>
        <LeaveDialog.Provider value={dismissed}>{children}</LeaveDialog.Provider>
      </div>
    </dialog>
  ), document.body);
}
