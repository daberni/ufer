import "./fixtures/dom-environment";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fireEvent, within } from "@testing-library/react";
import { render } from "./fixtures/intl";
import { createElement } from "react";
import type { Transaction } from "../src/features/transactions/types";
import { browser, wait, withQueryClient } from "./fixtures/browser";
import { stubCssModules } from "./fixtures/css-modules";

stubCssModules();

// A categorized transfer keeps its category picker; an uncategorized one shows its type instead.
const savings = {
  id: "synthetic-savings",
  name: "Synthetic savings goal",
  color: "#4f8a5b",
  icon: null
};

const transfer: Transaction = {
  trade: null,
  id: "transfer-row",
  date: "2026-09-02",
  amount_minor: -35000,
  currency: "EUR",
  booking_date: null,
  source: "bank",
  instructed_amount_minor: null,
  instructed_currency: null,
  counterparty: "Synthetic savings",
  description: "Standing order",
  source_counterparty: "Synthetic savings",
  source_description: "Standing order",
  hidden: false,
  account_name: "Synthetic checking",
  category_id: savings.id,
  category_source: "rule",
  category_rule_id: null,
  automatic_assignment: null,
  split: null,
  type: "transfer",
  type_source: "auto",
  type_rule_id: null,
  account_id: "checking",
  manual_account: false,
  account_archived: false,
  counterpart_archived: false,
  entered: false,
  follows_import: false,
  created_counterpart: false,
  counterpart: {
    id: "other",
    account_name: "Synthetic savings",
    date: "2026-09-02",
    entered: false
  }
};

test("editing a row opens its dialog and restores focus without turning category interactions into editing", async context => {
  const environment = browser(context);

  window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };

  window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };

  const { TransactionList } = await import("../src/features/transactions/components/transaction-list");
  const { TransactionRuleProvider } = await import("../src/features/transactions/components/transaction-rule-provider");
  const screen = render(withQueryClient(environment.queryClient, createElement(TransactionRuleProvider, {
    fallbackFocus: {
      current: null
    }
  }, createElement(TransactionList, {
    showsAccount: true,
    transactions: [transfer],
    categories: [savings]
  }))));
  const row = screen.getAllByRole("row")[1];
  const edit = within(row).getByRole("button", {
    name: "Edit transaction: Synthetic savings"
  });

  fireEvent.focus(within(row).getByRole("combobox"));
  assert.equal(screen.queryByRole("dialog"), null);

  edit.focus();
  fireEvent.click(edit);
  await wait(0);
  assert.ok(screen.getByRole("dialog", {
    name: "Edit transaction"
  }));
  fireEvent.click(screen.getByRole("button", {
    name: "Close dialog"
  }));
  await wait(0);
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(document.activeElement, edit);
  assert.equal(screen.getAllByRole("columnheader").length, 5);
  assert.ok(within(row).getByRole("img", {
    name: "Transfer"
  }));
  assert.ok(within(row).getByText("to Synthetic savings"));
});

for (const archived of [{
  account_archived: true
}, {
  counterpart_archived: true
}]) {
  test(`a booking with ${Object.keys(archived)[0]} keeps its edit action and category picker, since archiving freezes only bookkeeping`, async context => {
    const environment = browser(context);
    const { TransactionList } = await import("../src/features/transactions/components/transaction-list");
    const { TransactionRuleProvider } = await import("../src/features/transactions/components/transaction-rule-provider");
    const screen = render(withQueryClient(environment.queryClient, createElement(TransactionRuleProvider, {
      fallbackFocus: {
        current: null
      }
    }, createElement(TransactionList, {
      showsAccount: true,
      transactions: [{
        ...transfer,
        ...archived
      }],
      categories: [savings]
    }))));
    const row = screen.getAllByRole("row")[1];

    assert.ok(within(row).getByRole("button", {
      name: /Edit transaction/
    }));
    assert.ok(within(row).getByRole("combobox"));
  });
}

test("an uncategorized transfer shows its type instead of a category picker, since it never counts in reports", async context => {
  const environment = browser(context);
  const { TransactionList } = await import("../src/features/transactions/components/transaction-list");
  const { TransactionRuleProvider } = await import("../src/features/transactions/components/transaction-rule-provider");
  const screen = render(withQueryClient(environment.queryClient, createElement(TransactionRuleProvider, {
    fallbackFocus: {
      current: null
    }
  }, createElement(TransactionList, {
    showsAccount: true,
    transactions: [{
      ...transfer,
      category_id: null
    }],
    categories: [savings]
  }))));
  const row = screen.getAllByRole("row")[1];

  assert.equal(within(row).queryByRole("combobox"), null);
  assert.ok(within(row).getByRole("cell", {
    name: "Transfer"
  }));
});
