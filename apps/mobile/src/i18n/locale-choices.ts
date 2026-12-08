import { enumKey, LOCALES, type Locale, type Translator } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";

export interface LocaleChoice {
  readonly value: Locale;
  readonly label: string;
}

/** One picker choice per supported Locale, so a new Locale reaches every language picker. */
export const localeChoices = (t: Translator["t"]): ReadonlyArray<LocaleChoice> =>
  Arr.map(LOCALES, (value) => ({ value, label: t(enumKey({ name: "locale", value })) }));
