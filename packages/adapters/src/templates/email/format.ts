/**
 * Locale formatting for email copy. Local to the email templates; the PDF stream keeps its own
 * helpers. Every table is `Localized`, so a new Locale fails typecheck until it has a row here.
 *
 * Non-breaking spaces: every formatter here returns U+00A0 (NBSP) wherever a line must not
 * break: between digit groups and before the currency in amounts written number first
 * ("58 100,00 Kč", "1 234,50 EUR"), between the code and the number in en amounts
 * ("CZK 58,100.00"), between date parts ("16. 11. 2026", "16 Nov 2026"), and between a count and
 * its unit ("24 hodin", "64 KB"). The plain-text part keeps U+00A0 as is; the HTML part writes it
 * as `&nbsp;` (see `escapeHtml`).
 */
import {
  formatEmailDate,
  type IsoDate,
  type Locale,
  type Localized,
  type Money,
  MoneyMath,
} from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

export const NBSP = " ";

/** Digit grouping, decimal mark and currency placement per locale (Intl/CLDR conventions). */
interface NumberStyle {
  readonly group: string;
  readonly decimal: string;
  /** en writes "CZK 58,100.00"; the others write the amount first. */
  readonly currencyFirst: boolean;
  /** Signs that replace the ISO code; only cs uses them ("Kč", "€"). */
  readonly signs: Readonly<Record<string, string>>;
}

const ISO_CODES_ONLY: Readonly<Record<string, string>> = {};

const NUMBER_STYLE: Localized<NumberStyle> = {
  cs: { group: NBSP, decimal: ",", currencyFirst: false, signs: { CZK: "Kč", EUR: "€" } },
  en: { group: ",", decimal: ".", currencyFirst: true, signs: ISO_CODES_ONLY },
  pl: { group: NBSP, decimal: ",", currencyFirst: false, signs: ISO_CODES_ONLY },
  sk: { group: NBSP, decimal: ",", currencyFirst: false, signs: ISO_CODES_ONLY },
  uk: { group: NBSP, decimal: ",", currencyFirst: false, signs: ISO_CODES_ONLY },
  vi: { group: ".", decimal: ",", currencyFirst: false, signs: ISO_CODES_ONLY },
};

const groupDigits = (digits: string, separator: string): string =>
  Str.replace(/\B(?=(\d{3})+(?!\d))/g, separator)(digits);

/**
 * Rounds half away from zero to the currency's minor unit, then formats without floating point.
 * cs "58 100,00 Kč", "-1 234,50 €"; en "CZK 58,100.00", "-EUR 12.00"; pl/sk/uk "1 234,50 EUR";
 * vi "1.234,50 EUR".
 */
export const formatMoney: {
  (locale: Locale): (money: Money) => string;
  (money: Money, locale: Locale): string;
} = Fn.dual(2, (money: Money, locale: Locale): string => {
  const style = NUMBER_STYLE[locale];
  const scale = MoneyMath.minorUnitScale(money.currency);
  const units = MoneyMath.toMinorUnits(money);
  const negative = units < 0n;
  const digits = Str.padStart(scale + 1, "0")((negative ? -units : units).toString());
  const fractionStart = digits.length - scale;
  const whole = Str.slice(0, fractionStart)(digits);
  const fraction = Str.slice(fractionStart)(digits);
  const sign = negative ? "-" : "";
  const number = groupDigits(whole, style.group) + (scale > 0 ? style.decimal + fraction : "");
  const currency = style.signs[money.currency] ?? money.currency;
  return style.currencyFirst
    ? `${sign}${currency}${NBSP}${number}`
    : `${sign}${number}${NBSP}${currency}`;
});

/** Calendar date without zero padding, with nonbreaking spaces. */
export const formatDate: {
  (locale: Locale): (date: IsoDate) => string;
  (date: IsoDate, locale: Locale): string;
} = Fn.dual(2, (date: IsoDate, locale: Locale) => formatEmailDate(locale)(date));

/** Plural category of a whole count; en and vi use fewer forms and repeat them in `UnitForms`. */
type PluralCategory = "one" | "few" | "many";

const slavicFew = (n: number): boolean =>
  n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14);

const czechSlovakPlural = (n: number): PluralCategory => {
  if (n === 1) return "one";
  if (n >= 2 && n <= 4) return "few";
  return "many";
};

const polishPlural = (n: number): PluralCategory => {
  if (n === 1) return "one";
  return slavicFew(n) ? "few" : "many";
};

const ukrainianPlural = (n: number): PluralCategory => {
  if (n % 10 === 1 && n % 100 !== 11) return "one";
  return slavicFew(n) ? "few" : "many";
};

/** cs/sk: 1, 2-4, rest. pl: 1, 2-4 except 12-14 (22, 23), rest. uk: also 21, 31, ... take "one". */
const PLURAL_RULE: Localized<(n: number) => PluralCategory> = {
  cs: czechSlovakPlural,
  en: (n) => (n === 1 ? "one" : "many"),
  pl: polishPlural,
  sk: czechSlovakPlural,
  uk: ukrainianPlural,
  vi: () => "many",
};

type UnitForms = Readonly<Record<PluralCategory, string>>;

const forms = (one: string, few: string, many: string): UnitForms => ({ one, few, many });

/** Accusative forms ("platí 1 hodinu"); for days they equal the nominative ("3 dny po splatnosti"). */
const UNITS: Localized<{
  readonly day: UnitForms;
  readonly hour: UnitForms;
  readonly minute: UnitForms;
}> = {
  cs: {
    day: forms("den", "dny", "dní"),
    hour: forms("hodinu", "hodiny", "hodin"),
    minute: forms("minutu", "minuty", "minut"),
  },
  en: {
    day: forms("day", "days", "days"),
    hour: forms("hour", "hours", "hours"),
    minute: forms("minute", "minutes", "minutes"),
  },
  pl: {
    day: forms("dzień", "dni", "dni"),
    hour: forms("godzinę", "godziny", "godzin"),
    minute: forms("minutę", "minuty", "minut"),
  },
  sk: {
    day: forms("deň", "dni", "dní"),
    hour: forms("hodinu", "hodiny", "hodín"),
    minute: forms("minútu", "minúty", "minút"),
  },
  uk: {
    day: forms("день", "дні", "днів"),
    hour: forms("годину", "години", "годин"),
    minute: forms("хвилину", "хвилини", "хвилин"),
  },
  vi: {
    day: forms("ngày", "ngày", "ngày"),
    hour: forms("giờ", "giờ", "giờ"),
    minute: forms("phút", "phút", "phút"),
  },
};

const count = (n: number, locale: Locale, unit: keyof (typeof UNITS)[Locale]): string =>
  `${n}${NBSP}${UNITS[locale][unit][PLURAL_RULE[locale](n)]}`;

/**
 * A validity period in the accusative ("Odkaz platí 24 hodin", "platí 1 hodinu"); en "24 hours".
 * Whole days and whole hours use the larger unit.
 */
export const formatDuration: {
  (locale: Locale): (minutes: number) => string;
  (minutes: number, locale: Locale): string;
} = Fn.dual(2, (minutes: number, locale: Locale): string => {
  if (minutes > 0 && minutes % 1440 === 0) return count(minutes / 1440, locale, "day");
  if (minutes > 0 && minutes % 60 === 0) return count(minutes / 60, locale, "hour");
  return count(minutes, locale, "minute");
});

/** Days in a count phrase: cs "1 den", "3 dny", "10 dní"; en "1 day", "10 days". */
export const formatDays =
  (locale: Locale) =>
  (days: number): string =>
    count(days, locale, "day");

/** Attachment size in KB (rounded up) below 1 MB, else MB with one decimal: cs "1,5 MB", en "1.5 MB". */
export const formatFileSize: {
  (locale: Locale): (bytes: number) => string;
  (bytes: number, locale: Locale): string;
} = Fn.dual(2, (bytes: number, locale: Locale): string => {
  const kb = Math.max(1, Math.ceil(bytes / 1024));
  if (kb < 1024) return `${kb}${NBSP}KB`;
  const mb = (Math.round((bytes / (1024 * 1024)) * 10) / 10).toFixed(1);
  return `${Str.replace(".", NUMBER_STYLE[locale].decimal)(mb)}${NBSP}MB`;
});
