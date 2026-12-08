/**
 * Display formatting for the PDF templates: per-Locale money, dates, quantities and rates. The
 * email templates keep their own helpers (no cross-imports between the two streams).
 */

import type { CurrencyCode, IsoDate, Locale, Localized } from "@kvitbit/domain/contract";
import { MoneyMath } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

const TRAILING_ZEROES = /0+$/;

const NBSP = " ";
const MINUS = "−";
const THOUSANDS_SEPARATOR = /\B(?=(\d{3})+(?!\d))/g;

export const escapeHtml = (text: string): string =>
  Fn.pipe(
    text,
    Str.replaceAll("&", "&amp;"),
    Str.replaceAll("<", "&lt;"),
    Str.replaceAll(">", "&gt;"),
    Str.replaceAll('"', "&quot;"),
    Str.replaceAll("'", "&#39;"),
  );

const EN_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

interface DateParts {
  readonly y: string | undefined;
  readonly m: string | undefined;
  readonly d: string | undefined;
}

interface LocaleFormat {
  readonly group: string;
  readonly decimal: string;
  /** Between the number and "%". */
  readonly percentGap: string;
  /** Currency symbols printed instead of the ISO code; other currencies print their code. */
  readonly symbols: Readonly<Record<string, string>>;
  readonly date: (parts: DateParts) => string;
}

const dotted = ({ y, m, d }: DateParts): string => `${d}.${m}.${y}`;
const spacedDotted = ({ y, m, d }: DateParts): string => `${d}.${NBSP}${m}.${NBSP}${y}`;

/** Number, percent, currency and date conventions per Locale (CLDR, digits always grouped). */
const FORMATS: Localized<LocaleFormat> = {
  cs: {
    group: NBSP,
    decimal: ",",
    percentGap: NBSP,
    symbols: { CZK: "Kč", EUR: "€" },
    date: spacedDotted,
  },
  en: {
    group: ",",
    decimal: ".",
    percentGap: "",
    symbols: {},
    date: ({ y, m, d }) => `${d} ${EN_MONTHS[Number(m) - 1] ?? m} ${y}`,
  },
  pl: { group: NBSP, decimal: ",", percentGap: "", symbols: {}, date: dotted },
  sk: { group: NBSP, decimal: ",", percentGap: NBSP, symbols: {}, date: spacedDotted },
  uk: { group: NBSP, decimal: ",", percentGap: "", symbols: {}, date: dotted },
  vi: {
    group: ".",
    decimal: ",",
    percentGap: "",
    symbols: {},
    date: ({ y, m, d }) => `${d}/${m}/${y}`,
  },
};

/**
 * Fixed-scale decimal (half away from zero) with locale separators and a typographic minus.
 * `trim` drops trailing zeros (quantities).
 */
const formatDecimal = (
  value: BigDecimal.BigDecimal,
  scale: number,
  lang: Locale,
  trim = false,
): string => {
  const rounded = BigDecimal.scale(
    BigDecimal.round(value, { scale, mode: "half-from-zero" }),
    scale,
  );
  const negative = rounded.value < 0n;
  const digits = Str.padStart(
    scale + 1,
    "0",
  )((negative ? -rounded.value : rounded.value).toString());
  const int = Str.slice(0, digits.length - scale)(digits);
  let frac = Str.slice(digits.length - scale)(digits);
  if (trim) frac = Str.replace(TRAILING_ZEROES, "")(frac);
  const { group, decimal } = FORMATS[lang];
  const grouped = Str.replace(THOUSANDS_SEPARATOR, group)(int);
  return `${negative ? MINUS : ""}${grouped}${frac === "" ? "" : decimal + frac}`;
};

/** The Locale's symbol for a currency ("Kč" in cs), else its ISO code. */
export const currencyUnit: {
  (lang: Locale): (currency: CurrencyCode) => string;
  (currency: CurrencyCode, lang: Locale): string;
} = Fn.dual(
  2,
  (currency: CurrencyCode, lang: Locale): string => FORMATS[lang].symbols[currency] ?? currency,
);

/** "48 500,00 Kč" / "48,500.00 CZK" / "48.500,00 CZK", at the currency's minor unit. */
export const formatMoney: {
  (currency: CurrencyCode, lang: Locale): (amount: BigDecimal.BigDecimal) => string;
  (amount: BigDecimal.BigDecimal, currency: CurrencyCode, lang: Locale): string;
} = Fn.dual(3, (amount: BigDecimal.BigDecimal, currency: CurrencyCode, lang: Locale): string => {
  const number = formatDecimal(amount, MoneyMath.minorUnitScale(currency), lang);
  return `${number}${NBSP}${currencyUnit(currency, lang)}`;
});

export const formatQuantity: {
  (lang: Locale): (q: BigDecimal.BigDecimal) => string;
  (q: BigDecimal.BigDecimal, lang: Locale): string;
} = Fn.dual(2, (q: BigDecimal.BigDecimal, lang: Locale): string => formatDecimal(q, 6, lang, true));

/** "21 %" (cs, sk) / "21%". */
export const formatPercent: {
  (lang: Locale): (p: BigDecimal.BigDecimal) => string;
  (p: BigDecimal.BigDecimal, lang: Locale): string;
} = Fn.dual(2, (p: BigDecimal.BigDecimal, lang: Locale): string => {
  const n = formatDecimal(p, 2, lang, true);
  return `${n}${FORMATS[lang].percentGap}%`;
});

/** Exchange rates print exactly as used, padded to the CNB's three decimals. */
export const formatRate: {
  (lang: Locale): (rate: BigDecimal.BigDecimal) => string;
  (rate: BigDecimal.BigDecimal, lang: Locale): string;
} = Fn.dual(2, (rate: BigDecimal.BigDecimal, lang: Locale): string =>
  // At least the CNB's three decimals, never fewer than the rate actually carries.
  formatDecimal(rate, Math.max(3, BigDecimal.normalize(rate).scale), lang),
);

const formatDateParts = (
  y: string | undefined,
  m: string | undefined,
  d: string | undefined,
  lang: Locale,
): string => FORMATS[lang].date({ y, m, d });

/** "02. 11. 2026" (cs, sk) / "02 Nov 2026" / "02.11.2026" (pl, uk) / "02/11/2026" (vi). */
export const formatDate: {
  (lang: Locale): (date: IsoDate) => string;
  (date: IsoDate, lang: Locale): string;
} = Fn.dual(2, (date: IsoDate, lang: Locale): string => {
  const [y, m, d] = Str.split(date, "-");
  return formatDateParts(y, m, d, lang);
});

/** An ISO instant as a Europe/Prague wall-clock date and time. */
export const formatDateTime: {
  (lang: Locale): (iso: string) => string;
  (iso: string, lang: Locale): string;
} = Fn.dual(2, (iso: string, lang: Locale): string => {
  const date = DateTime.make(iso);
  if (Option.isNone(date)) return iso;
  const parts = Rec.fromEntries(
    Arr.map(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Prague",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZoneName: "short",
      }).formatToParts(DateTime.toDateUtc(date.value)),
      (p) => [p.type, p.value],
    ),
  );
  const day = formatDateParts(parts["year"], parts["month"], parts["day"], lang);
  return Str.trimEnd(`${day} ${parts["hour"]}:${parts["minute"]} ${parts["timeZoneName"] ?? ""}`);
});

/** "CZ65 2010 0000 0021 0148 2910". */
export const groupIban = (iban: string): string =>
  Fn.pipe(iban, Str.replace(/\s+/g, ""), Str.toUpperCase, Str.replace(/(.{4})(?=.)/g, "$1 "));
