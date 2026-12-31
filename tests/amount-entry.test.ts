import assert from "node:assert/strict";
import test from "node:test";
import { canonicalAmount, localizedAmount, minorUnits, readAmount } from "../src/lib/money";
import { suggestedType } from "../src/features/transactions/suggested-type";

test("amounts accept a decimal comma and a decimal point in every locale", () => {
  assert.deepEqual(readAmount("-12,50", "EUR", "de-AT"), {
    minor: -1250
  });
  assert.deepEqual(readAmount("-12.50", "EUR", "de-AT"), {
    minor: -1250
  });
  assert.deepEqual(readAmount("12,5", "EUR", "en"), {
    minor: 1250
  });
  assert.equal(canonicalAmount("0,99", "en"), "0.99");
});

test("thousands separators are ignored when grouping is unambiguous", () => {
  assert.equal(canonicalAmount("1.234,56", "de"), "1234.56");
  assert.equal(canonicalAmount("1,234.56", "de"), "1234.56");
  assert.equal(canonicalAmount("1 234,56", "de-AT"), "1234.56");
  assert.equal(canonicalAmount("1\u00a0234,56", "de-AT"), "1234.56");
  assert.equal(canonicalAmount("1\u2019234.50", "de-CH"), "1234.50");
  assert.equal(canonicalAmount("1.234.567", "de"), "1234567");
  assert.equal(canonicalAmount("1,234,567", "en"), "1234567");
});

test("a single separator followed by three digits groups thousands unless it is the locale's decimal separator", () => {
  assert.equal(canonicalAmount("1.234", "de"), "1234");
  assert.equal(canonicalAmount("1,234", "en"), "1234");
  assert.equal(canonicalAmount("1,234", "de"), "1.234");
  assert.equal(canonicalAmount("1.234", "en"), "1.234");
  assert.deepEqual(readAmount("1,234", "EUR", "de"), {
    problem: "decimals"
  });
});

test("signs are kept, including the typographic minus", () => {
  assert.equal(canonicalAmount("+12,50", "de"), "12.50");
  assert.equal(canonicalAmount("\u221212,50", "de"), "-12.50");
  assert.equal(canonicalAmount(" -0,5 ", "de"), "-0.5");
});

test("unreadable amounts name their problem", () => {
  for (const value of ["", "abc", "12,", ",5", "1,2,3", "1.23.4", "12.50.00", "1.234,5.6", "--1", "1-", "12 €", "1e3", "12,345,6"]) {
    assert.deepEqual(readAmount(value, "EUR", "de"), {
      problem: "format"
    }, value);
  }

  assert.deepEqual(readAmount("0,005", "EUR", "de"), {
    problem: "decimals"
  });
  assert.deepEqual(readAmount("12,5", "JPY", "de"), {
    problem: "decimals"
  });
  assert.deepEqual(readAmount("1.234,000", "KWD", "de"), {
    minor: 1234000
  });
  assert.deepEqual(readAmount("99999999999999999", "EUR", "de"), {
    problem: "range"
  });
});

test("the API keeps accepting only canonical decimals", () => {
  assert.equal(minorUnits("-12.50", "EUR"), -1250);
  assert.throws(() => minorUnits("-12,50", "EUR"), /decimal point/);
});

test("amount fields show minor units in the locale's number format without grouping", () => {
  assert.equal(localizedAmount(-123456, "EUR", "de"), "-1234,56");
  assert.equal(localizedAmount(-123456, "EUR", "en"), "-1234.56");
  assert.equal(localizedAmount(1234, "JPY", "de"), "1234");
});

test("an entered amount suggests the type in either number format", () => {
  assert.equal(suggestedType("-12,50", "de"), "expense");
  assert.equal(suggestedType("12,50", "de"), "income");
  assert.equal(suggestedType("0,00", "de"), null);
  assert.equal(suggestedType("abc", "de"), null);
});

test("prefills stay readable in locales whose decimal separator the parser does not accept", () => {
  for (const locale of ["ar-EG", "fa-IR"]) {
    assert.deepEqual(readAmount(localizedAmount(-1250, "EUR", locale), "EUR", locale), {
      minor: -1250
    });
  }
});

test("three-decimal prefills read back in locales that fall back to the decimal point", () => {
  for (const locale of ["ar-EG", "fa-IR", "en"]) {
    assert.deepEqual(readAmount(localizedAmount(-1250, "KWD", locale), "KWD", locale), {
      minor: -1250
    });
  }
});
