"use client";

import ui from "../../../components/ui/primitives.module.css";
import styles from "./account-detail-actions.module.css";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { clsx } from "clsx";
import { ArrowDownToLine, Plus } from "lucide-react";
import { ManualTransactionDialog } from "@/features/transactions/components/manual-transaction-dialog";
import { ImportFileDialog } from "@/features/imports/components/import-file-dialog";
import { acceptsFileImport } from "@/features/accounts/queries";
import type { Account } from "@/features/accounts/types";
import { AccountMenu } from "./account-menu";
import { TradeDialog } from "@/features/securities/components/trade-dialog";

/**
 * The selected account's actions in the page heading: its "…" menu, "Import file" for an account that accepts one and, for an active manual account, "Add transaction" (on a brokerage account "Add trade"). Phones offer them inside the menu.
 * Its balance is updated beside the balance. Changing accounts remounts the actions and closes their dialogs.
 * A holding's page shows only "Add trade": its heading names the security, so account management stays on the account page.
 */
export function AccountDetailActions({
  account,
  isin,
  manualAccounts
}: {
  account: Account;
  /** On a holding's page, the trade form starts with its security; null when the security has no ISIN. */
  isin?: string | null;
  manualAccounts: Account[];
}) {
  const t = useTranslations("accounts.actions");
  const [dialog, setDialog] = useState<"entry" | "import" | null>(null);
  const close = () => setDialog(null);
  const addTransaction = () => setDialog("entry");
  const importFile = () => setDialog("import");
  const brokerage = account.kind === "brokerage";
  // A holding's trade form identifies its security by ISIN, so a security without one gets no Add trade there.
  const acceptsEntries = account.provider === "manual" && account.archived_at === null && isin !== null;
  const label = brokerage ? t("addTrade") : t("addTransaction");
  const holding = isin !== undefined;
  const importable = !holding && acceptsFileImport(account);

  return (
    <>
      {!holding && (
        <AccountMenu
          account={account}
          addTransaction={acceptsEntries ? addTransaction : undefined}
          addLabel={label}
          importFile={importable ? importFile : undefined}
        />
      )}
      {importable && (
        <button className={clsx(ui["button"], ui["phone-hidden"])} onClick={importFile}>
          <ArrowDownToLine size={15} />
          {t("importFile")}
        </button>
      )}
      {acceptsEntries && (
        <button className={clsx(ui["button"], ui["primary"], !holding && styles["add"])} onClick={addTransaction}>
          <Plus size={15} />
          {label}
        </button>
      )}
      {dialog === "entry" && (brokerage ? (
        <TradeDialog
          brokerageAccounts={[account]}
          accountId={account.id}
          isin={isin ?? undefined}
          settlementAccounts={manualAccounts}
          close={close}
        />
      ) : <ManualTransactionDialog accounts={manualAccounts} accountId={account.id} close={close} />)}
      {dialog === "import" && <ImportFileDialog accountId={account.id} close={close} />}
    </>
  );
}
