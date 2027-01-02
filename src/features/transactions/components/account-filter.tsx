"use client";

import { useTranslations } from "next-intl";
import { Select } from "@/components/ui/select";
import { setAccountFilter, useAccountFilter } from "@/client/use-app-url";
import type { Account } from "@/features/accounts/types";

type Props = {
  /** The accounts offered; archived ones follow in a group of their own. Until they load, only "All accounts" is offered and the URL keeps the selection. */
  accounts: Account[];
  className?: string;
};

/** Narrows the transaction list or the insights to one account, kept in the URL. */
export function AccountFilter({
  accounts,
  className
}: Props) {
  const t = useTranslations("transactions.filters");
  const active = accounts.filter(account => account.archived_at === null);
  const archived = accounts.filter(account => account.archived_at !== null);

  return (
    <Select
      className={className}
      aria-label={t("account")}
      value={useAccountFilter()}
      onChange={event => setAccountFilter(event.target.value)}
    >
      <option value="">{t("allAccounts")}</option>
      <AccountOptions accounts={active} />
      {archived.length > 0 && (
        <optgroup label={t("archivedAccounts")}>
          <AccountOptions accounts={archived} />
        </optgroup>
      )}
    </Select>
  );
}

function AccountOptions({ accounts }: {
  accounts: Account[]
}) {
  return accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>);
}
