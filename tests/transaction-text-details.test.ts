import "./fixtures/dom-environment";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fireEvent, within } from "@testing-library/react";
import { render } from "./fixtures/intl";
import { createElement } from "react";
import type { Transaction } from "../src/features/transactions/types";
import { browser, wait, withQueryClient } from "./fixtures/browser";
import { stubCssModules } from "./fixtures/css-modules";

stubCssModules();

const fullPayee = "Synthetic merchant with a long counterparty reference ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const fullDescription = "Card purchase from a synthetic merchant\nReference AT000000000000000000000000000000000000000000000000000000000000000000";
const booking: Transaction = {
  trade: null,
  id: "readable-booking",
  date: "2026-09-02",
  amount_minor: -1250,
  currency: "EUR",
  booking_date: null,
  source: "bank",
  instructed_amount_minor: null,
  instructed_currency: null,
  counterparty: fullPayee,
  description: fullDescription,
  source_counterparty: fullPayee,
  source_description: fullDescription,
  hidden: false,
  account_name: "Synthetic checking",
  category_id: null,
  category_source: "rule",
  category_rule_id: null,
  automatic_assignment: null,
  split: null,
  type: "expense",
  type_source: "auto",
  type_rule_id: null,
  account_id: "checking",
  manual_account: false,
  account_archived: false,
  counterpart_archived: false,
  entered: false,
  follows_import: false,
  created_counterpart: false,
  counterpart: null
};

async function showBooking(context: TestContext, transaction = booking) {
  const environment = browser(context);

  window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };

  window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };

  const { TransactionList } = await import("../src/features/transactions/components/transaction-list");
  const { TransactionRuleProvider } = await import("../src/features/transactions/components/transaction-rule-provider");

  return render(withQueryClient(environment.queryClient, createElement(TransactionRuleProvider, {
    fallbackFocus: {
      current: null
    }
  }, createElement(TransactionList, {
    showsAccount: true,
    pairsTransfers: true,
    transactions: [transaction],
    categories: []
  }))));
}

async function openDialog(screen: Awaited<ReturnType<typeof showBooking>>) {
  fireEvent.click(screen.getAllByRole("button", {
    name: /^Edit transaction/
  })[0]!);
  await wait(0);

  return screen.getByRole("dialog", {
    name: "Edit transaction"
  });
}

/** The value a labelled fact shows in the dialog's facts list. */
function fact(dialog: HTMLElement, label: string) {
  const term = within(dialog).queryAllByText(label).find(element => element.tagName === "DT");

  return term?.nextElementSibling?.textContent;
}

test("a card has no disclosure; its dialog keeps the complete bank text readable", async context => {
  const longDescription = fullDescription.replace("\n", " ");
  const screen = await showBooking(context, {
    ...booking,
    description: longDescription,
    source_description: longDescription
  });

  assert.equal(screen.container.querySelector("details"), null);
  const dialog = await openDialog(screen);

  assert.ok(within(dialog).getByDisplayValue(fullPayee));
  const fields = [...dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].map(field => field.value);

  assert.ok(fields.includes(longDescription), JSON.stringify(fields));
});

test("the dialog shows the booking's date, bank booking date, account, original amount and source", async context => {
  const screen = await showBooking(context, {
    ...booking,
    date: "2026-09-02",
    booking_date: "2026-09-04",
    instructed_amount_minor: -1400,
    instructed_currency: "USD"
  });
  const dialog = await openDialog(screen);

  assert.match(fact(dialog, "Date") ?? "", /2/);
  assert.match(fact(dialog, "Booked by the bank") ?? "", /4/);
  assert.equal(fact(dialog, "Account"), "Synthetic checking");
  assert.match(fact(dialog, "Original amount") ?? "", /14\.00/);
  assert.equal(fact(dialog, "Source"), "Bank sync");
});

test("a bank booking date equal to the value date is not repeated", async context => {
  const screen = await showBooking(context, {
    ...booking,
    booking_date: booking.date
  });
  const dialog = await openDialog(screen);

  assert.equal(fact(dialog, "Booked by the bank"), undefined);
});

test("a description without a payee is the row's title and is not repeated as its description line", async context => {
  const screen = await showBooking(context, {
    ...booking,
    counterparty: "",
    description: "Standing order rent"
  });
  const visible = screen.getAllByText("Standing order rent");

  assert.equal(visible.length, 1);
  assert.ok(visible[0]!.closest("button"), "The description takes the payee's place as the editable title.");
});

test("a frozen entered booking, which has no text fields, lists its full payee and description", async context => {
  const screen = await showBooking(context, {
    ...booking,
    source: "entered",
    manual_account: true,
    entered: true,
    account_archived: true
  });
  const dialog = await openDialog(screen);

  assert.equal(fact(dialog, "Payee"), fullPayee);
  assert.equal(fact(dialog, "Description"), fullDescription);
});

test("an imported multi-line description is listed with its line breaks beside the single-line field", async context => {
  const screen = await showBooking(context);
  const dialog = await openDialog(screen);

  assert.equal(fact(dialog, "Description"), fullDescription);
});
