/**
 * Language pickers. Options come from `I18n.LOCALES` and names from a `Localized` table, so a new
 * Locale appears in every picker and fails typecheck here until it has a name.
 */

import { byLocale, type Localized } from "@kvitbit/domain";
import { I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { Locale } from "./prefs";

/** Each language in its own name, so readers find theirs whatever the current UI language. */
export const LOCALE_NAME: Localized<string> = {
  cs: "Čeština",
  en: "English",
  pl: "Polski",
  sk: "Slovenčina",
  uk: "Українська",
  vi: "Tiếng Việt",
};

export interface LocaleOption {
  readonly value: Locale;
  readonly label: string;
  /** The label's own language, for screen-reader pronunciation. */
  readonly lang: Locale;
}

/** One select option per Locale, labelled with its native name. */
export const localeOptions: ReadonlyArray<LocaleOption> = Arr.map(I18n.LOCALES, (locale) => ({
  value: locale,
  label: byLocale(locale, LOCALE_NAME),
  lang: locale,
}));

/** One segmented-control item per Locale, labelled with its upper-case code (`CS`, `PL`, …). */
export const localeCodeItems: ReadonlyArray<{ readonly id: Locale; readonly label: string }> =
  Arr.map(I18n.LOCALES, (locale) => ({ id: locale, label: Str.toUpperCase(locale) }));
