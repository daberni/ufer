import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { act, fireEvent } from "@testing-library/react";
import { render } from "./fixtures/intl";
import { createElement, useState, type ReactNode } from "react";
import { browser, wait } from "./fixtures/browser";
import { stubCssModules } from "./fixtures/css-modules";

stubCssModules();

// jsdom has no modal dialogs; these stand in for showModal and close. Browsers queue the close event, so the stand-in does too.
function modalDialogs(context: TestContext) {
  browser(context);

  const prototype = window.HTMLDialogElement.prototype;

  prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };

  prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    window.setTimeout(() => this.dispatchEvent(new window.Event("close")));
  };
}

/** Answers each discard question with the next answer and records the questions. */
function confirmAnswers(...answers: boolean[]) {
  const questions: string[] = [];

  window.confirm = (question?: string) => {
    questions.push(String(question));

    const answer = answers.shift();

    assert.notEqual(answer, undefined, "unexpected discard question");

    return answer!;
  };

  return questions;
}

/** Back, as the browser's button or Android's gesture outside a dialog's own handling, followed by the resulting popstate. */
async function back() {
  act(() => window.history.back());
  await wait(1);
}

/** Types into a field the way a person does: a press on it first, then the new value. */
function typeInto(field: HTMLInputElement, value: string) {
  fireEvent.pointerDown(field);
  fireEvent.change(field, {
    target: {
      value
    }
  });
}

async function renderDialogs(context: TestContext, options: {
  changed?: boolean
} = {}) {
  modalDialogs(context);

  const { Dialog } = await import("../src/components/ui/dialog");

  function Dialogs() {
    const [outer, setOuter] = useState(true);
    const [inner, setInner] = useState(false);
    let innerDialog: ReactNode = null;

    if (inner) {
      innerDialog = createElement(Dialog, {
        title: "Add category",
        onClose: () => setInner(false),
        children: createElement("p", null, "Category fields")
      });
    }

    if (!outer) {
      return null;
    }

    return createElement(Dialog, {
      title: "Edit transaction",
      onClose: () => setOuter(false),
      children: [
        createElement("form", {
          key: "form"
        }, createElement("input", {
          name: "payee",
          "aria-label": "Payee",
          defaultValue: "Bakery"
        })),
        createElement("button", {
          key: "open",
          type: "button",
          onClick: () => setInner(true)
        }, "New category"),
        createElement("span", {
          key: "inner"
        }, innerDialog)
      ]
    });
  }

  const trigger = document.createElement("button");

  document.body.append(trigger);
  trigger.focus();

  const startLength = window.history.length;
  const screen = render(createElement(Dialogs));
  const dialogTitles = () => [...document.querySelectorAll("dialog h2")].map(title => title.textContent);

  if (options.changed) {
    typeInto(screen.getByLabelText("Payee") as HTMLInputElement, "Bakery Ltd");
  }

  return {
    ...screen,
    dialogTitles,
    startLength,
    trigger
  };
}

test("Back closes the topmost dialog first, then the next, and leaves history as it was", async context => {
  const {
    dialogTitles,
    getByText,
    startLength,
    trigger
  } = await renderDialogs(context);

  assert.equal(window.history.length, startLength + 1);

  fireEvent.click(getByText("New category"));
  assert.deepEqual(dialogTitles(), ["Edit transaction", "Add category"]);
  assert.equal(window.history.length, startLength + 2);

  await back();
  assert.deepEqual(dialogTitles(), ["Edit transaction"]);

  await back();
  assert.deepEqual(dialogTitles(), []);
  assert.equal(document.activeElement, trigger);
  assert.equal(window.history.state?.uferDialog, undefined);
});

test("closing a dialog by its button removes its history entry, so the next Back leaves the page's entry", async context => {
  const {
    getByRole,
    dialogTitles
  } = await renderDialogs(context);
  const before = window.history.state?.uferDialog;

  assert.ok(before);

  fireEvent.click(getByRole("button", {
    name: "Close dialog"
  }));
  await wait(1);

  assert.deepEqual(dialogTitles(), []);
  assert.equal(window.history.state?.uferDialog, undefined);
});

test("an unchanged dialog closes without asking", async context => {
  const { dialogTitles } = await renderDialogs(context);

  confirmAnswers();
  await back();

  assert.deepEqual(dialogTitles(), []);
});

test("with changed input, Back asks; keeping the input leaves the dialog open with its entry restored, discarding closes it", async context => {
  const { dialogTitles } = await renderDialogs(context, {
    changed: true
  });
  const questions = confirmAnswers(false, true);

  await back();
  assert.deepEqual(dialogTitles(), ["Edit transaction"]);
  assert.ok(window.history.state?.uferDialog);

  await back();
  assert.deepEqual(dialogTitles(), []);
  assert.equal(questions.length, 2);
  assert.match(questions[0]!, /not been saved/);
});

test("with changed input, the close button, Escape and an outside press ask before discarding", async context => {
  const {
    dialogTitles,
    getByRole
  } = await renderDialogs(context, {
    changed: true
  });
  const dialog = document.querySelector("dialog")!;
  const questions = confirmAnswers(false, false, false, true);

  fireEvent.click(getByRole("button", {
    name: "Close dialog"
  }));

  const escape = new window.Event("cancel", {
    cancelable: true
  });

  act(() => {
    dialog.dispatchEvent(escape);
  });
  assert.equal(escape.defaultPrevented, true);

  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  assert.deepEqual(dialogTitles(), ["Edit transaction"]);
  assert.equal(questions.length, 3);

  fireEvent.click(getByRole("button", {
    name: "Close dialog"
  }));
  await wait(1);
  assert.deepEqual(dialogTitles(), []);
});

test("a dialog the browser closes despite the prevented Escape opens again when the person keeps the input", async context => {
  const { dialogTitles } = await renderDialogs(context, {
    changed: true
  });
  const dialog = document.querySelector("dialog")!;

  confirmAnswers(false);
  act(() => {
    dialog.dispatchEvent(new window.Event("cancel", {
      cancelable: true
    }));
    dialog.close();
  });
  await wait(1);

  assert.equal(dialog.open, true);
  assert.deepEqual(dialogTitles(), ["Edit transaction"]);
});

test("a value changed back to its original closes without asking", async context => {
  const {
    dialogTitles,
    getByLabelText
  } = await renderDialogs(context, {
    changed: true
  });

  typeInto(getByLabelText("Payee") as HTMLInputElement, "Bakery");
  confirmAnswers();
  await back();

  assert.deepEqual(dialogTitles(), []);
});

test("values a form fills in before the first interaction do not count as changes", async context => {
  const {
    dialogTitles,
    getByLabelText
  } = await renderDialogs(context);
  const payee = getByLabelText("Payee") as HTMLInputElement;

  payee.value = "Loaded later";
  confirmAnswers();
  fireEvent.keyDown(document.querySelector("dialog")!, {
    key: "Tab"
  });
  await back();

  assert.deepEqual(dialogTitles(), []);
});
