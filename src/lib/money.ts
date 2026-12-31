import { ValidationError } from "./errors";
import { cachedFormat, defaultFormatLocale } from "./locale";

// Pinned minor units of the currencies stored so far; HUF keeps 2 although the runtime formats it with 0.
const pinnedExponents: Record<string, number> = {
  EUR: 2,
  USD: 2,
  GBP: 2,
  CHF: 2,
  SEK: 2,
  NOK: 2,
  DKK: 2,
  PLN: 2,
  CZK: 2,
  HUF: 2,
  RON: 2,
  BGN: 2,
  JPY: 0,
  ISK: 0,
  KWD: 3,
  BHD: 3
};

const supportedCurrencies = new Set(Intl.supportedValuesOf("currency"));

/** Decimal places of a currency: pinned for stored currencies, otherwise from the runtime's ISO 4217 data; undefined for unknown codes. */
export function currencyExponent(currency: string) {
  if (Object.hasOwn(pinnedExponents, currency)) {
    return pinnedExponents[currency];
  }

  if (!supportedCurrencies.has(currency)) {
    return undefined;
  }

  return new Intl.NumberFormat(defaultFormatLocale, {
    style: "currency",
    currency
  }).resolvedOptions().maximumFractionDigits;
}

/** The uppercase code when the runtime supports the currency, otherwise null. */
export function parseCurrencyCode(value: string) {
  const code = value.toUpperCase();

  return supportedCurrencies.has(code) ? code : null;
}

/** Why an entered amount cannot be read: not a number, more decimals than the currency has, or beyond the supported range. */
export type AmountProblem = "format" | "decimals" | "range";

export type AmountReading = {
  minor: number;
  problem?: undefined;
} | {
  minor?: undefined;
  problem: AmountProblem;
};

/** Reads a canonical decimal such as "-12.50" into minor units of a supported currency. */
function readCanonical(value: string, exponent: number): AmountReading {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value);

  if (!match) {
    return {
      problem: "format"
    };
  }

  const fraction = match[3] || "";

  if (fraction.length > exponent && /[1-9]/.test(fraction.slice(exponent))) {
    return {
      problem: "decimals"
    };
  }

  const factor = 10n ** BigInt(exponent);
  const absolute = BigInt(match[2]) * factor + BigInt(fraction.slice(0, exponent).padEnd(exponent, "0") || "0");
  const result = Number(match[1] === "-" ? -absolute : absolute);

  if (!Number.isSafeInteger(result)) {
    return {
      problem: "range"
    };
  }

  return {
    minor: result
  };
}

function requireExponent(currency: string) {
  const exponent = currencyExponent(currency);

  if (exponent === undefined) {
    throw new ValidationError(`Unsupported currency: ${currency}`);
  }

  return exponent;
}

const problemMessages: Record<AmountProblem, string> = {
  format: "Invalid amount; use a decimal point.",
  decimals: "The amount has too many decimal places.",
  range: "The amount exceeds the supported range."
};

/** Minor units of a canonical decimal amount as the API exchanges it, for example "-12.50". */
export function minorUnits(value: string, currency = "EUR"): number {
  const reading = readCanonical(value.trim(), requireExponent(currency));

  if (reading.problem) {
    throw new ValidationError(problemMessages[reading.problem]);
  }

  return reading.minor;
}

const separatorFormats = new Map<string, Intl.NumberFormat>();

/** The locale's decimal separator, for example "," in German. */
export function decimalSeparator(locale: string) {
  const parts = cachedFormat(separatorFormats, locale, "decimal", supported => new Intl.NumberFormat(supported)).formatToParts(1.5);

  return parts.find(part => part.type === "decimal")?.value ?? ".";
}

/** The decimal mark an amount field shows and treats as decimal when alone: the comma where the locale uses one, otherwise the point the parser also reads. */
function fieldDecimalSeparator(locale: string) {
  return decimalSeparator(locale) === "," ? "," : ".";
}

/** Ignored inside an entered amount: spaces, including no-break and narrow no-break spaces, and apostrophes used as group separators. */
const groupingMarks = /[\s\u00a0\u202f'\u2019]/g;

/**
 * An amount as a person types it, in canonical form, or null when it is not a number. Decimal comma and decimal point are both accepted. When both appear, the last one
 * separates the decimals; a single separator other than the locale's decimal separator followed by exactly three digits groups thousands, so "1.234" is 1234 in German.
 */
export function canonicalAmount(value: string, locale: string): string | null {
  const match = /^([+\-\u2212]?)([\d.,]+)$/.exec(value.trim().replace(groupingMarks, ""));

  if (!match) {
    return null;
  }

  const negative = match[1] === "-" || match[1] === "\u2212";
  const canonical = canonicalDigits(match[2], locale);

  if (canonical === null) {
    return null;
  }

  return negative ? `-${canonical}` : canonical;
}

function canonicalDigits(digits: string, locale: string) {
  const separators = [...digits].filter(character => character === "." || character === ",");

  if (separators.length === 0) {
    return digits;
  }

  const last = separators[separators.length - 1];
  const mixed = separators.some(character => character !== last);
  const single = separators.length === 1;
  const groupsThousands = !mixed && (!single || (last !== fieldDecimalSeparator(locale) && /^\d+[.,]\d{3}$/.test(digits)));
  const decimalMark = groupsThousands ? null : last;
  const [whole, fraction, extra] = decimalMark ? digits.split(decimalMark) : [digits];

  if (extra !== undefined || fraction === "" || !groupedWhole(whole)) {
    return null;
  }

  const plainWhole = whole.replace(/[.,]/g, "");

  return fraction === undefined ? plainWhole : `${plainWhole}.${fraction}`;
}

/** A whole part is plain digits or digits grouped in threes by one separator. */
function groupedWhole(whole: string) {
  return /^\d+$/.test(whole) || /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(whole);
}

/** An amount as a person types it, in the locale's or the canonical number format, read into minor units or the problem that prevents it. */
export function readAmount(value: string, currency: string, locale: string): AmountReading {
  const canonical = canonicalAmount(value, locale);

  if (canonical === null) {
    return {
      problem: "format"
    };
  }

  return readCanonical(canonical, requireExponent(currency));
}

const moneyFormats = new Map<string, Intl.NumberFormat>();

function moneyFormat(locale: string, currency: string, signed: boolean) {
  return cachedFormat(moneyFormats, locale, `${currency}:${signed}`, supported => {
    const exponent = currencyExponent(currency) ?? 2;

    return new Intl.NumberFormat(supported, {
      style: "currency",
      currency,
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
      signDisplay: signed ? "exceptZero" : "auto"
    });
  });
}

/** Minor units in the locale's standard currency format, for example -123456 EUR as "-€1,234.56" in English. */
export function money(value: number, currency: string, locale: string) {
  return moneyFormat(locale, currency, false).format(value / 10 ** (currencyExponent(currency) ?? 2));
}

/** Like money, but positive amounts also carry a plus sign, for example "+€12.50"; zero stays unsigned. */
export function signedMoney(value: number, currency: string, locale: string) {
  return moneyFormat(locale, currency, true).format(value / 10 ** (currencyExponent(currency) ?? 2));
}

/** Minor units as a plain decimal string for an amount field, for example -1250 EUR as "-12.50". */
export function decimalAmount(value: number, currency = "EUR") {
  const exponent = currencyExponent(currency) ?? 2;
  const digits = String(Math.abs(value)).padStart(exponent + 1, "0");
  const whole = digits.slice(0, digits.length - exponent);
  const fraction = digits.slice(digits.length - exponent);
  const sign = value < 0 ? "-" : "";

  return exponent ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

/** Minor units as an amount field shows them, without grouping and with a decimal comma where the locale uses one, for example -1250 EUR as "-12,50" in German. */
export function localizedAmount(value: number, currency: string, locale: string) {
  const amount = decimalAmount(value, currency);

  // Other separators, such as the Arabic "٫", fall back to the point, which the parser then reads as decimal too.
  return fieldDecimalSeparator(locale) === "," ? amount.replace(".", ",") : amount;
}
