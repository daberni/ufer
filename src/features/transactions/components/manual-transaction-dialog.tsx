"use client";

import ui from "../../../components/ui/primitives.module.css";

import { useId, useState } from "react";
import { clsx } from "clsx";
import { Plus } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/form-error";
import { Select } from "@/components/ui/select";
import { useDialogSubmit } from "@/components/ui/use-dialog-submit";
import { automaticCategory, CategoryPicker, type CategoryAssignmentValue } from "@/features/categorization/components/category-picker";
import { useCategories } from "@/features/categorization/queries";
import { useEnterTransaction, type NewEntry } from "@/features/transactions/mutations";
import type { Account } from "@/features/accounts/types";
import { useLocale } from "@/client/locale-provider";
import { canonicalAmount } from "@/lib/money";
import { EntryFields } from "./entry-fields";
import { EntryTypeChoice, isBalanceEntryType, type NewEntryType } from "./entry-type-choice";
import { useTranslations } from "next-intl";

type Props = {
  /** The manual accounts a transaction can be entered on or transferred to. */
  accounts: Account[];
  /** Enters the transaction on this account; without it, the form offers a choice. */
  accountId?: string;
  close: () => void;
};

/** Enters a transaction on a manual account; a transfer to another manual account books its other side there as well. */
export function ManualTransactionDialog({
  accounts,
  accountId,
  close
}: Props) {
  const t = useTranslations("transactions.manual");

  return (
    <Dialog eyebrow={t("eyebrow")} title={t("title")} onClose={close}>
      <ManualTransactionForm accounts={accounts} accountId={accountId} close={close} />
    </Dialog>
  );
}

// Remembered per browser, so the next entry starts on the account used last.
const lastAccountKey = "ufer.entry.lastAccount";

// Remembering is a convenience: denied or full storage must never block opening the form or saving an entry.
function storedAccount() {
  try {
    return window.localStorage.getItem(lastAccountKey);
  } catch {
    return null;
  }
}

function rememberAccount(id: string) {
  try {
    window.localStorage.setItem(lastAccountKey, id);
  } catch {
    // The next entry starts on the first account instead.
  }
}

function lastUsedAccount(accounts: Account[]) {
  const stored = typeof window === "undefined" ? null : storedAccount();

  return accounts.find(item => item.id === stored)?.id ?? accounts[0]?.id ?? "";
}

/** The signed canonical amount: an expense and an outgoing transfer leave the account. The field already blocks unreadable text; the API explains anything it still rejects. */
function signedAmount(text: string, outgoing: boolean, locale: string) {
  const canonical = canonicalAmount(text, locale);

  if (canonical === null) {
    return text;
  }

  const unsigned = canonical.replace(/^-/, "");

  return outgoing && /[1-9]/.test(unsigned) ? `-${unsigned}` : unsigned;
}

function ManualTransactionForm({
  accounts,
  accountId,
  close
}: Props) {
  const t = useTranslations("transactions");
  const locale = useLocale();
  const [chosenAccountId, setAccountId] = useState(() => accountId ?? lastUsedAccount(accounts));
  const [type, setType] = useState<NewEntryType>("expense");
  const [incoming, setIncoming] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [category, setCategory] = useState<CategoryAssignmentValue>(automaticCategory);
  const categories = useCategories();
  const categoryFieldId = useId();
  const {
    error,
    pending,
    submit
  } = useDialogSubmit(useEnterTransaction(), close);
  const account = accounts.find(item => item.id === chosenAccountId);
  const targets = accounts.filter(item => item.id !== chosenAccountId && item.currency === account?.currency);
  const transfer = type === "transfer";
  const target = transfer ? targets.find(item => item.id === targetId) : undefined;
  const outgoing = type === "expense" || (transfer && !incoming);
  // A balance entry can raise or lower the balance, so its amount keeps the sign the user types.
  const signed = isBalanceEntryType(type);

  function entry(data: FormData): NewEntry {
    const fields = {
      date: String(data.get("date")),
      amount: signed ? canonicalAmount(String(data.get("amount")), locale) ?? String(data.get("amount")) : signedAmount(String(data.get("amount")), outgoing, locale),
      counterparty: String(data.get("counterparty") ?? ""),
      description: String(data.get("description") ?? ""),
      category_id: category === automaticCategory ? undefined : category,
      type
    };

    if (!transfer) {
      return fields;
    }

    return {
      ...fields,
      transfer: target ? {
        account_id: target.id
      } : null
    };
  }

  return (
    <form
      className={ui["form"]}
      onSubmit={event => submit(event, data => {
        rememberAccount(chosenAccountId);

        return {
          accountId: chosenAccountId,
          entry: entry(data)
        };
      })}
    >
      <EntryTypeChoice value={type} onChange={setType} />
      {accountId && account ? (
        <p className={ui["form-description"]}>{account.name} · {account.currency}</p>
      ) : (
        <label>
          {t("manual.account")}
          <Select name="account_id" value={chosenAccountId} onChange={event => setAccountId(event.target.value)}>
            {accounts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </label>
      )}
      {transfer && (
        <>
          <div className={ui["form-grid"]}>
            <label>
              {t("manual.direction")}
              <Select name="direction" value={incoming ? "in" : "out"} onChange={event => setIncoming(event.target.value === "in")}>
                <option value="out">{t("manual.outgoing")}</option>
                <option value="in">{t("manual.incoming")}</option>
              </Select>
            </label>
            <label>
              {t("manual.otherAccount")}
              <Select name="target_account_id" value={target?.id ?? ""} onChange={event => setTargetId(event.target.value)}>
                <option value="">{t("manual.noOtherAccount")}</option>
                {targets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </Select>
            </label>
          </div>
          <p className={ui["form-hint"]} role="status">{target ? t("manual.linkedHint", {
            account: target.name
          }) : t("manual.untrackedHint")}</p>
        </>
      )}
      <EntryFields
        currency={account?.currency ?? "EUR"}
        signed={signed}
        payee={!target}
      />
      <div className={ui["field"]}>
        <label htmlFor={categoryFieldId}>{t("manual.category")}</label>
        <CategoryPicker
          id={categoryFieldId}
          name="category"
          categories={categories.data ?? []}
          value={category}
          includeAutomatic
          includeUncategorized
          onChange={setCategory}
        />
      </div>
      <p className={ui["form-hint"]}>{t("manual.automaticHint")}</p>
      <FormError failure={error} />
      <button className={clsx(ui["button"], ui["primary"], ui["full-width"])} disabled={pending || !account}>
        {t("manual.title")} <Plus size={16} />
      </button>
    </form>
  );
}
