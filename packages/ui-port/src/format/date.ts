import { byLocale, type Localized } from "@kvitbit/domain/contract";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { INTL_TAG, type Locale } from "../i18n/locale";
import { stringifyJson } from "../json";

const ISO_CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH = /^\d{4}-\d{2}$/;

/** Business time zone: dates on documents are Europe/Prague calendar dates. */
export const BUSINESS_TIME_ZONE = "Europe/Prague";

export interface CalendarDate {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number;
}

/** Parses `YYYY-MM-DD`; impossible days (2026-02-30) give undefined. */
export const parseIsoDate = (iso: string): CalendarDate | undefined => {
  const m = ISO_CALENDAR_DATE.exec(iso);
  if (m === null) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const actual = DateTime.toPartsUtc(toUtc({ year, month, day }));
  if (actual.year !== year || actual.month !== month || actual.day !== day) {
    return undefined;
  }
  return { year, month, day };
};

const toUtc = (date: CalendarDate): DateTime.Utc =>
  DateTime.makeUnsafe(Date.UTC(2000, date.month - 1, date.day)).pipe(
    DateTime.setPartsUtc({ year: date.year }),
  );

const asDate = (value: string | CalendarDate): CalendarDate => {
  if (!Predicate.isString(value)) return value;
  return Option.getOrThrowWith(
    Option.fromUndefinedOr(parseIsoDate(value)),
    () => new RangeError(`Not an ISO calendar date: ${value}`),
  );
};

const cache = new Map<string, Intl.DateTimeFormat>();
const dateFormat = (locale: Locale, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const id = `${locale}|${stringifyJson(options)}`;
  let format = cache.get(id);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(INTL_TAG[locale], options);
    cache.set(id, format);
  }
  return format;
};

/**
 * - `default`: numeric where day-first numerals are the local norm (cs `23. 11. 2026`,
 *   pl `23.11.2026`, vi `23/11/2026`); en `23 Nov 2026` (unambiguous for foreign readers)
 * - `numeric`: cs `23. 11. 2026`, en `23/11/2026`
 * - `long`: cs `23. listopadu 2026`, en `23 November 2026`
 */
export type DateStyle = "default" | "numeric" | "long";

const DEFAULT_MONTH: Localized<"numeric" | "short"> = {
  cs: "numeric",
  en: "short",
  pl: "numeric",
  sk: "numeric",
  uk: "numeric",
  vi: "numeric",
};

const monthFor = (locale: Locale, style: DateStyle): "numeric" | "short" | "long" => {
  if (style === "long") return "long";
  return style === "numeric" ? "numeric" : byLocale(locale, DEFAULT_MONTH);
};

const optionsFor = (locale: Locale, style: DateStyle): Intl.DateTimeFormatOptions => ({
  day: "numeric",
  month: monthFor(locale, style),
  year: "numeric",
  timeZone: "UTC",
});

/** Between date and time; dates lead in every locale (Intl puts the time first in vi). */
const DATE_TIME_SEPARATOR: Localized<string> = {
  cs: " ",
  en: ", ",
  pl: ", ",
  sk: " ",
  uk: ", ",
  vi: " ",
};

/** Formats a calendar date (no time-zone shift: the date is the date). */
export const formatDate = ({
  locale,
  date,
  style = "default",
}: {
  readonly locale: Locale;
  readonly date: string | CalendarDate;
  readonly style?: DateStyle;
}): string =>
  dateFormat(locale, optionsFor(locale, style)).format(DateTime.toEpochMillis(toUtc(asDate(date))));

const parseInstantMillis = (instant: string | Date): number => {
  // Date.parse interprets offsetless timestamps in the device's time zone.
  const parsed = Predicate.isString(instant) ? Date.parse(instant) : instant.getTime();
  const dateValue = Option.getOrThrowWith(
    DateTime.make(parsed),
    () => new RangeError(`Not a timestamp: ${String(instant)}`),
  );
  return DateTime.toEpochMillis(dateValue);
};

const formatMillisDate = (
  locale: Locale,
  millis: number,
  style: DateStyle,
  timeZone: string,
): string => dateFormat(locale, { ...optionsFor(locale, style), timeZone }).format(millis);

/** Formats an instant (ISO timestamp or Date) as a localized date in Europe/Prague. */
export const formatInstantDate = ({
  locale,
  instant,
  style = "default",
  timeZone = BUSINESS_TIME_ZONE,
}: {
  readonly locale: Locale;
  readonly instant: string | Date;
  readonly style?: DateStyle;
  readonly timeZone?: string;
}): string => formatMillisDate(locale, parseInstantMillis(instant), style, timeZone);

const formatMillisTime = (locale: Locale, millis: number, timeZone: string): string =>
  dateFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(millis);

/** Formats an instant (ISO timestamp or Date) as a 24-hour time in Europe/Prague: `14:05`. */
export const formatTime = ({
  locale,
  instant,
  timeZone = BUSINESS_TIME_ZONE,
}: {
  readonly locale: Locale;
  readonly instant: string | Date;
  readonly timeZone?: string;
}): string => formatMillisTime(locale, parseInstantMillis(instant), timeZone);

/** Formats an instant (ISO timestamp or Date) in Europe/Prague: cs `23. 11. 2026 14:05`. */
export const formatDateTime = ({
  locale,
  instant,
  timeZone = BUSINESS_TIME_ZONE,
}: {
  readonly locale: Locale;
  readonly instant: string | Date;
  readonly timeZone?: string;
}): string => {
  const millis = parseInstantMillis(instant);
  const date = formatMillisDate(locale, millis, "default", timeZone);
  const time = formatMillisTime(locale, millis, timeZone);
  return `${date}${byLocale(locale, DATE_TIME_SEPARATOR)}${time}`;
};

/** Month label for report buckets (`YYYY-MM` or a date): cs `listopad 2026`, en `November 2026`. */
export const formatMonth: {
  (month: string | CalendarDate): (locale: Locale) => string;
  (locale: Locale, month: string | CalendarDate): string;
} = Fn.dual(2, (locale: Locale, month: string | CalendarDate): string => {
  const date = Predicate.isString(month) && ISO_MONTH.test(month) ? `${month}-01` : month;
  return dateFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(
    DateTime.toEpochMillis(toUtc(asDate(date))),
  );
});

/** Short month label for chart axes (`YYYY-MM` or a date): cs `lis`, en `Nov`. */
export const formatMonthShort: {
  (month: string | CalendarDate): (locale: Locale) => string;
  (locale: Locale, month: string | CalendarDate): string;
} = Fn.dual(2, (locale: Locale, month: string | CalendarDate): string => {
  const date = Predicate.isString(month) && ISO_MONTH.test(month) ? `${month}-01` : month;
  return dateFormat(locale, { month: "short", timeZone: "UTC" }).format(
    DateTime.toEpochMillis(toUtc(asDate(date))),
  );
});

/** Formats only the `keep` fields of `date` (a range start drops what the end repeats). */
const partial = (locale: Locale, date: CalendarDate, keep: Intl.DateTimeFormatOptions): string =>
  dateFormat(locale, { ...keep, timeZone: "UTC" }).format(DateTime.toEpochMillis(toUtc(date)));

/**
 * Day width of a range start, matching the locale's `default` date (uk pads: `01.11.2026`).
 * Ranges drop the start's month and year, so every entry assumes day-month-year order
 * (pinned per locale by tests): a locale that orders them otherwise needs its own layout.
 */
const RANGE_DAY: Localized<"numeric" | "2-digit"> = {
  cs: "numeric",
  en: "numeric",
  pl: "numeric",
  sk: "numeric",
  uk: "2-digit",
  vi: "numeric",
};

/**
 * Compact inclusive range from Intl date pieces (no `formatRange`, which older Hermes lacks):
 * cs `1.–23. 11. 2026`, `1. 10. – 23. 11. 2026`, `1. 12. 2025 – 23. 1. 2026`;
 * en `1–23 Nov 2026`, `1 Oct – 23 Nov 2026`, `1 Dec 2025 – 23 Jan 2026`.
 * A single-day range prints one date.
 */
export const formatDateRange: {
  (from: string | CalendarDate, to: string | CalendarDate): (locale: Locale) => string;
  (locale: Locale, from: string | CalendarDate, to: string | CalendarDate): string;
} = Fn.dual(3, (locale: Locale, from: string | CalendarDate, to: string | CalendarDate): string => {
  const a = asDate(from);
  const b = asDate(to);
  const end = formatDate({ locale, date: b });
  if (a.year !== b.year) return `${formatDate({ locale, date: a })} – ${end}`;
  const day = byLocale(locale, RANGE_DAY);
  if (a.month !== b.month)
    return `${partial(locale, a, { day, month: monthFor(locale, "default") })} – ${end}`;
  return a.day === b.day ? end : `${partial(locale, a, { day })}–${end}`;
});
