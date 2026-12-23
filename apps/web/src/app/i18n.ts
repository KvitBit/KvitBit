/**
 * Text resolution for views. Catalog keys come from @kvitbit/ui-port/i18n; web-only copy that the
 * shared catalog does not carry lives next to the page that uses it as a `Copy` table.
 */

import type { Localized } from "@kvitbit/domain";
import { I18n, type Text } from "@kvitbit/ui-port";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";

export type Translator = I18n.Translator;
export const translator = (locale: I18n.Locale): Translator => I18n.translator(locale);

/** A copy table: the same keys in every Locale, checked by the type (`Localized`). */
export type Copy<K extends string> = Localized<Readonly<Record<K, string>>>;

/**
 * `Fn.dual` guard for helpers whose data-first form is `(locale, key, params?)`. Arity cannot tell
 * `(locale, key)` from `(key, params)`, so it checks for a Locale followed by a string key.
 */
export const isLocaleFirst = (args: IArguments): boolean =>
  I18n.isLocale(args[0]) && Predicate.isString(args[1]);

export const copy =
  <K extends string>(table: Copy<K>) =>
  (locale: I18n.Locale, key: K, params?: Readonly<Record<string, string | number>>): string => {
    const raw = table[locale][key];
    return params === undefined ? raw : I18n.interpolate(locale, raw, params);
  };

const textOfImpl = (t: Translator, text: Text): string => t.translate(text);

export const textOf: {
  (text: Text): (t: Translator) => string;
  (t: Translator, text: Text): string;
} = Fn.dual(2, textOfImpl);
