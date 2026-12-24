import type { ImportProviderIdSchema } from "@kvitbit/api-contract";
import { byLocale, type Locale, type Localized } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { interpolate, pluralCategory } from "../i18n/translate";
import type { TextParam } from "../text";
import { cs } from "./import-session-locales/cs";
import { en } from "./import-session-locales/en";
import { pl } from "./import-session-locales/pl";
import { sk } from "./import-session-locales/sk";
import type { AnySessionPlural, ImportSessionCatalog } from "./import-session-locales/types";
import { uk } from "./import-session-locales/uk";
import { vi } from "./import-session-locales/vi";
import { importProviders } from "./imports";
import { type ExplainedImportWarning, importCopies, importWarningReasons } from "./imports-copy";

type ImportProvider = typeof ImportProviderIdSchema.Type;
type KnownSessionReason = keyof typeof en.reasons;

export type { ImportSessionCatalog } from "./import-session-locales/types";

/** Every locale's import-session copy catalog, exported for parity and invariant tests. */
export const importSessionCatalogs: Localized<ImportSessionCatalog> = {
  cs,
  en,
  pl,
  sk,
  uk,
  vi,
};

export const importSessionCopy = (locale: Locale): ImportSessionCatalog =>
  byLocale(locale, importSessionCatalogs);

export const formatSessionText = ({
  locale,
  template,
  params,
}: {
  readonly locale: Locale;
  readonly template: string;
  readonly params?: Readonly<Record<string, TextParam>> | undefined;
}): string => interpolate(locale, template, params);

/** Selects a CLDR plural form via `pluralCategory` and interpolates `count` + extra params. */
export const selectSessionPlural = ({
  locale,
  forms,
  count,
  extra,
}: {
  readonly locale: Locale;
  readonly forms: AnySessionPlural;
  readonly count: number;
  readonly extra?: Readonly<Record<string, TextParam>> | undefined;
}): string => {
  const category = pluralCategory(locale, count);
  const template = forms[category] ?? forms.other ?? "";
  return interpolate(locale, template, extra === undefined ? { count } : { count, ...extra });
};

/** Joins non-empty parts using localized comma + conjunction ("A, B and C"). */
export const joinSessionList = ({
  locale,
  parts,
}: {
  readonly locale: Locale;
  readonly parts: ReadonlyArray<string>;
}): string => {
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0] ?? "";
  const copy = importSessionCopy(locale);
  const head = Arr.take(parts, parts.length - 1);
  const tail = parts.at(-1) ?? "";
  return `${Arr.join(head, copy.listSeparator)}${copy.listConjunction}${tail}`;
};

export const importProviderLabel = ({
  provider,
  locale,
}: {
  readonly provider: ImportProvider;
  readonly locale: Locale;
}): string => {
  const found = Arr.findFirst(importProviders, (option) => option.id === provider);
  if (Option.isSome(found) && found.value.name !== null) return found.value.name;
  return byLocale(locale, importCopies).other;
};

export const importProviderMonogram = (provider: ImportProvider): string | null =>
  Arr.findFirst(importProviders, (option) => option.id === provider).pipe(
    Option.map((option) => option.monogram),
    Option.getOrNull,
  );

const knownSessionReasons: ReadonlySet<string> = new Set(Rec.keys(en.reasons));
const isKnownSessionReason = (code: string): code is KnownSessionReason =>
  knownSessionReasons.has(code);

const explainedWarnings: ReadonlySet<string> = new Set(Rec.keys(importWarningReasons.en));
const isExplainedWarning = (code: string): code is ExplainedImportWarning =>
  explainedWarnings.has(code);

/** Explains a server `reason` code (`import.*` or domain `IssueCode`); any other refusal reads as a failed save, and any other code as invalid data. */
export const importSessionReasonText: {
  (locale: Locale): (reason: string) => string;
  (reason: string, locale: Locale): string;
} = Fn.dual(2, (reason: string, locale: Locale): string => {
  const copy = importSessionCopy(locale);
  if (isKnownSessionReason(reason)) return copy.reasons[reason];
  if (isExplainedWarning(reason)) return byLocale(locale, importWarningReasons)[reason];
  if (Str.startsWith("conflict.")(reason)) return copy.reasons["import.failed"];
  return byLocale(locale, importWarningReasons)["import.invalid"];
});
