"use client";

import ui from "./primitives.module.css";

import styles from "./dialog.module.css";
import { clsx } from "clsx";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { pushDialogEntry } from "@/client/dialog-history";

type Props = {
  title: string;
  /** A small line above the title. */
  eyebrow?: string;
  closeLabel?: string;
  /** A wider dialog for forms that lay their fields out in columns. */
  wide?: boolean;
  /** Whether the dialog holds changed input; dismissing it then asks before discarding. Forms inside can report it through useDialogDirty instead. */
  dirty?: boolean;
  /** Called when the person dismisses the dialog; the opener then stops rendering it. */
  onClose: () => void;
  children: ReactNode;
};

const DirtyContext = createContext<((dirty: boolean) => void) | null>(null);

/** Reports whether a form inside the enclosing dialog holds changed input, so dismissing the dialog asks before discarding it. */
export function useDialogDirty(dirty: boolean) {
  const report = useContext(DirtyContext);

  useEffect(() => {
    report?.(dirty);

    return () => report?.(false);
  }, [report, dirty]);
}

/** Returns an input handler for a form inside a dialog; once a field changes, dismissing the dialog asks before discarding the input. */
export function useDialogChanges() {
  const [changed, setChanged] = useState(false);

  useDialogDirty(changed);

  return () => setChanged(true);
}

/**
 * A modal dialog that is open while it is mounted. It opens with showModal, restores focus to the element focused before it when it unmounts and closes
 * on its close button, Escape, Back and a press that starts and ends on the backdrop; with changed input, each of these asks before discarding it. It
 * renders into the document body, so a dialog opened from inside a form or another dialog does not nest its form in theirs.
 */
export function Dialog({
  title,
  eyebrow,
  closeLabel,
  wide = false,
  dirty = false,
  onClose,
  children
}: Props) {
  const t = useTranslations("common");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  const dirtyRef = useRef(dirty);
  const reportedDirty = useRef(false);
  const discardQuestion = useRef("");
  const pressStartedOnBackdrop = useRef(false);
  const titleId = useId();
  const reportDirty = useRef((value: boolean) => {
    reportedDirty.current = value;
  }).current;

  useEffect(() => {
    onCloseRef.current = onClose;
    dirtyRef.current = dirty;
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

  /** Closes the dialog unless it holds changed input the person wants to keep; returns whether it closed. */
  function dismissed() {
    const changed = dirtyRef.current || reportedDirty.current;

    if (changed && !window.confirm(discardQuestion.current)) {
      return false;
    }

    onCloseRef.current();

    return true;
  }

  return createPortal((
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={clsx(styles["modal"], wide && styles["wide"])}
      // React events bubble through portals; a submit inside must not reach a form around the opener.
      onSubmit={event => event.stopPropagation()}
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
            onClick={dismissed}
          >
            <X size={20} />
          </button>
        </div>
        <DirtyContext.Provider value={reportDirty}>
          {children}
        </DirtyContext.Provider>
      </div>
    </dialog>
  ), document.body);
}
