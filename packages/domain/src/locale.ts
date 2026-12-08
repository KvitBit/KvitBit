/** Helpers for Locale-keyed data; `LOCALES` and `Locale` live in `./vocabulary`. */
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Locale } from "./vocabulary";

/** A value per Locale. Object literals typed with it must name every Locale and no other key. */
export type Localized<T> = Readonly<Record<Locale, T>>;

/** Picks the entry for `locale`; the table type makes callers cover every Locale. */
export const byLocale: {
  <T>(map: Localized<T>): (locale: Locale) => T;
  <T>(locale: Locale, map: Localized<T>): T;
} = Fn.dual(2, <T>(locale: Locale, map: Localized<T>): T => map[locale]);

export const isLocale: (value: string) => value is Locale = Schema.is(Locale);

const SUBTAG_SEPARATOR = /[-_]/;

/**
 * Reads a Locale from one language tag such as `pl`, ` SK `, `uk-UA` or `vi_VN` (not an
 * Accept-Language list): trims, ignores case and keeps the primary subtag. Returns `undefined`
 * for any other language; it applies no aliases (`cz` is a country code, not a language).
 */
export const parseLocale = (value: string): Locale | undefined => {
  const [primary = ""] = Str.split(SUBTAG_SEPARATOR)(Str.toLowerCase(Str.trim(value)));
  return isLocale(primary) ? primary : undefined;
};
