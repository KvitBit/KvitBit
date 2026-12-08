import type { Localized } from "@kvitbit/domain/contract";
import type { TextParam } from "../text";
import type { Locale } from "./locale";

/**
 * CLDR cardinal categories each locale's catalog must spell out, matching
 * `Intl.PluralRules(INTL_TAG[locale]).resolvedOptions().pluralCategories` (pinned by tests).
 */
export const PLURAL_SLOTS = {
  cs: ["one", "few", "many", "other"],
  en: ["one", "other"],
  pl: ["one", "few", "many", "other"],
  sk: ["one", "few", "many", "other"],
  uk: ["one", "few", "many", "other"],
  vi: ["other"],
} as const satisfies Localized<ReadonlyArray<Intl.LDMLPluralRule>>;

export type PluralSlot<L extends Locale> = (typeof PLURAL_SLOTS)[L][number];

/** Plural message of locale `L`: exactly its CLDR categories, no more and no fewer. */
export type Plural<L extends Locale> = { readonly [S in PluralSlot<L>]: string };

export type Message<L extends Locale> = string | Plural<L>;
export type AnyMessage = string | Partial<Record<Intl.LDMLPluralRule, string>>;

/** Shape every `en` catalog section satisfies. */
export interface EnSection {
  readonly [key: string]: Message<"en">;
}

/** A `L` section has exactly the keys of its English source, plural where it is plural. */
export type LocaleSection<L extends Locale, E extends EnSection> = {
  readonly [K in keyof E]: E[K] extends string ? string : Plural<L>;
};

/** `{name}` placeholder names in a template literal type. */
export type Placeholders<S> = S extends `${string}{${infer P}}${infer R}`
  ? P | Placeholders<R>
  : never;

/** Placeholder names of a message; plurals also take `count`. */
export type ParamNames<M> = M extends string
  ? Placeholders<M>
  : M extends Plural<"en">
    ? Placeholders<M["one"]> | Placeholders<M["other"]> | "count"
    : never;

export type ParamsOf<M> = {
  readonly [P in ParamNames<M>]: P extends "count" ? number : TextParam;
};
