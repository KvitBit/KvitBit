import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
/**
 * Text resolution for views. Catalog keys come from @kvitbit/ui-port/i18n; web-only copy that the
 * shared catalog does not carry lives next to the page that uses it as a `Copy` table.
 */

import type { Localized } from "@kvitbit/domain";
import { I18n, type Text } from "@kvitbit/ui-port";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Locale } from "./prefs";

export type Translator = I18n.Translator;
export const translator = (locale: Locale): Translator => I18n.translator(locale);

/** A copy table: the same keys in every Locale, checked by the type (`Localized`). */
export type Copy<K extends string> = Localized<Readonly<Record<K, string>>>;

/**
 * `Fn.dual` guard for helpers whose data-first form is `(locale, key, params?)`. Arity cannot tell
 * `(locale, key)` from `(key, params)`, so it checks for a Locale followed by a string key.
 */
const isLocaleValue = Schema.is(Locale);
export const isLocaleFirst = (args: IArguments): boolean =>
  isLocaleValue(args[0]) && Predicate.isString(args[1]);

const copyToken = /(\{\w+\})/;

export const copy =
  <K extends string>(table: Copy<K>) =>
  (locale: Locale, key: K, params?: Readonly<Record<string, string | number>>): string => {
    const raw = table[locale][key];
    if (params === undefined) return raw;
    const tokens = Str.split(raw, copyToken);
    return Arr.join(
      Arr.map(tokens, (token, index) => {
        if (index % 2 === 0) return token;
        const value = params[Str.slice(1, -1)(token)];
        return value === undefined ? token : String(value);
      }),
      "",
    );
  };

const textOfImpl = (t: Translator, text: Text): string =>
  text.key === "error.offline"
    ? `${t.translate(text)} ${t.t("public.error.offline.body")}`
    : t.translate(text);

export const textOf: {
  (text: Text): (t: Translator) => string;
  (t: Translator, text: Text): string;
} = Fn.dual(2, textOfImpl);
