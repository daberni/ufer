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

// A categorized transfer keeps its category picker; an uncategorized one shows neither a picker nor its type there.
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
    account_id: "savings",
    account_name: "Synthetic savings",
    amount_minor: 35000,
    currency: "EUR",
    date: "2026-09-02",
    entered: false
  }
};

const expense: Transaction = {
  ...transfer,
  id: "expense-row",
  counterparty: "Synthetic market",
  type: "expense",
  counterpart: null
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
    viewedAccountId: "",
    transactions: [transfer, expense],
    categories: [savings]
  }))));
  const row = screen.getAllByRole("row")[1];
  const edit = within(row).getByRole("button", {
    name: "Edit transaction: Synthetic savings"
  });

  fireEvent.focus(within(screen.getAllByRole("row")[2]).getByRole("combobox"));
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
  // Listed once across accounts: both accounts as the route from one to the other and the moved amount without sign.
  assert.match(within(row).getAllByRole("cell")[1].textContent ?? "", /^TransferSynthetic checking to Synthetic savings/);
  assert.match(within(row).getAllByRole("cell").at(-1)?.textContent ?? "", /^€350\.00/);
});

test("a linked transfer keeps its leg's sign on an account page and shows the arriving amount across currencies", async context => {
  const environment = browser(context);
  const { TransactionList } = await import("../src/features/transactions/components/transaction-list");
  const { TransactionRuleProvider } = await import("../src/features/transactions/components/transaction-rule-provider");
  const incoming: Transaction = {
    ...transfer,
    id: "incoming-leg",
    amount_minor: 35000,
    account_id: "savings",
    account_name: "Synthetic savings",
    counterpart: {
      ...transfer.counterpart!,
      id: "transfer-row",
      account_id: "checking",
      account_name: "Synthetic checking",
      amount_minor: -35000
    }
  };
  const foreign: Transaction = {
    ...transfer,
    id: "foreign-leg",
    counterpart: {
      ...transfer.counterpart!,
      amount_minor: 40000,
      currency: "USD"
    }
  };
  const accountPage = render(withQueryClient(environment.queryClient, createElement(TransactionRuleProvider, {
    fallbackFocus: {
      current: null
    }
  }, createElement(TransactionList, {
    viewedAccountId: "savings",
    transactions: [incoming],
    categories: [savings]
  }))));
  const accountRow = accountPage.getAllByRole("row")[1];

  assert.match(within(accountRow).getAllByRole("cell").at(-1)?.textContent ?? "", /^\+€350\.00/);
  assert.match(within(accountRow).getAllByRole("cell")[0].textContent ?? "", /^TransferSynthetic checking to Synthetic savings/);
  accountPage.unmount();

  const crossAccount = render(withQueryClient(environment.queryClient, createElement(TransactionRuleProvider, {
    fallbackFocus: {
      current: null
    }
  }, createElement(TransactionList, {
    viewedAccountId: "",
    transactions: [foreign],
    categories: [savings]
  }))));
  const amount = within(crossAccount.getAllByRole("row")[1]).getAllByRole("cell").at(-1)?.textContent ?? "";

  assert.match(amount, /^€350\.00\$400\.00 on arrival/);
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
      viewedAccountId: "",
      transactions: [{
        ...expense,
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

test("a transfer leaves the category cell empty and names its type once, even with a category, since it never counts in reports", async context => {
  const environment = browser(context);
  const { TransactionList } = await import("../src/features/transactions/components/transaction-list");
  const { TransactionRuleProvider } = await import("../src/features/transactions/components/transaction-rule-provider");
  const screen = render(withQueryClient(environment.queryClient, createElement(TransactionRuleProvider, {
    fallbackFocus: {
      current: null
    }
  }, createElement(TransactionList, {
    viewedAccountId: "",
    transactions: [transfer],
    categories: [savings]
  }))));
  const row = screen.getAllByRole("row")[1];

  assert.equal(within(row).queryByRole("combobox"), null);
  assert.equal(within(row).getAllByRole("cell")[0].textContent, "");
  assert.equal(within(row).getAllByRole("img", {
    name: "Transfer"
  }).length, 1);
});

test("a transactions list filtered to one account keeps that account's signed leg and currency of a cross-currency transfer", async context => {
  const environment = browser(context);
  const { TransactionList } = await import("../src/features/transactions/components/transaction-list");
  const { TransactionRuleProvider } = await import("../src/features/transactions/components/transaction-rule-provider");
  const incoming: Transaction = {
    ...transfer,
    id: "incoming-leg",
    amount_minor: 40000,
    currency: "USD",
    account_id: "savings",
    account_name: "Synthetic savings",
    counterpart: {
      ...transfer.counterpart!,
      id: "transfer-row",
      account_id: "checking",
      account_name: "Synthetic checking",
      amount_minor: -35000,
      currency: "EUR"
    }
  };
  const screen = render(withQueryClient(environment.queryClient, createElement(TransactionRuleProvider, {
    fallbackFocus: {
      current: null
    }
  }, createElement(TransactionList, {
    viewedAccountId: "savings",
    transactions: [incoming, {
      ...expense,
      account_id: "savings",
      account_name: "Synthetic savings"
    }],
    categories: [savings]
  }))));
  const [, row, expenseRow] = screen.getAllByRole("row");

  // The date below the amount shows only in a narrow table.
  assert.match(within(row).getAllByRole("cell").at(-1)?.textContent ?? "", /^\+\$400\.00Sep 2, 2026$/);
  // All rows belong to the filtered account, so one column holds the type icon with a transfer's route or the category instead of repeating the account.
  assert.deepEqual(screen.getAllByRole("columnheader").map(header => header.textContent), ["Payee / description", "Category / account", "Date", "Amount"]);
  assert.match(within(row).getAllByRole("cell")[0].textContent ?? "", /^TransferSynthetic checking to Synthetic savings/);
  assert.equal(within(row).queryByRole("combobox"), null);
  assert.ok(within(within(expenseRow).getAllByRole("cell")[0]).getByRole("combobox"));
  assert.equal(within(expenseRow).queryByText("Synthetic savings"), null);
});
