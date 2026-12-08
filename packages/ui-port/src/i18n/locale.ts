import {
  LOCALES as DOMAIN_LOCALES,
  type Locale as DomainLocale,
  isLocale as isDomainLocale,
  type Localized,
  parseLocale,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";

/** UI language. Same literals as the domain `Locale` (documents and emails use it too). */
export type Locale = DomainLocale;

export const LOCALES: ReadonlyArray<Locale> = DOMAIN_LOCALES;

/** The product's home language: used when nothing about the user is known. */
export const DEFAULT_LOCALE: Locale = "cs";

/** The catalog every other locale falls back to; `en` is the source of truth for keys. */
export const FALLBACK_LOCALE: Locale = "en";

/** BCP 47 tag each locale formats with (en-GB: day-first dates, as on Czech invoices). */
export const INTL_TAG: Localized<string> = {
  cs: "cs-CZ",
  en: "en-GB",
  pl: "pl-PL",
  sk: "sk-SK",
  uk: "uk-UA",
  vi: "vi-VN",
};

export const isLocale: (value: string) => value is Locale = isDomainLocale;

const firstLocale = (candidates: ReadonlyArray<string | null | undefined>): Option.Option<Locale> =>
  Arr.findFirst(candidates, (candidate) =>
    candidate === null || candidate === undefined
      ? Option.none()
      : Option.fromNullishOr(parseLocale(candidate)),
  );

/**
 * Picks a UI locale from language tags in priority order (navigator.languages, a stored
 * preference, `parseAcceptLanguage` output). The first tag whose primary subtag is a Locale
 * wins; unknown languages are skipped and `fallback` (default `DEFAULT_LOCALE`) is returned.
 */
export const negotiateLocale: {
  (fallback?: Locale): (candidates: ReadonlyArray<string | null | undefined>) => Locale;
  (candidates: ReadonlyArray<string | null | undefined>, fallback?: Locale): Locale;
} = Fn.dual(
  (args) => Arr.isArray(args[0]),
  (
    candidates: ReadonlyArray<string | null | undefined>,
    fallback: Locale = DEFAULT_LOCALE,
  ): Locale => Option.getOrElse(firstLocale(candidates), () => fallback),
);

interface WeightedTag {
  readonly tag: string;
  readonly quality: number;
  readonly order: number;
}

const qualityOf = (params: ReadonlyArray<string>): number =>
  Option.match(
    Arr.findFirst(Arr.map(params, Fn.flow(Str.trim, Str.toLowerCase)), Str.startsWith("q=")),
    {
      onNone: () => 1,
      onSome: (q) => Number.parseFloat(Str.slice(2)(q)),
    },
  );

const weighTag = (entry: string, order: number): WeightedTag => {
  const [tag = "", ...params] = Str.split(Str.trim(entry), ";");
  return { tag: Str.trim(tag), quality: qualityOf(params), order };
};

const isAcceptable = ({ tag, quality }: WeightedTag): boolean =>
  tag !== "" && tag !== "*" && Number.isFinite(quality) && quality > 0;

/** Parses an `Accept-Language` header into tags ordered by quality (q=0 entries dropped). */
export const parseAcceptLanguage = (header: string | null | undefined): ReadonlyArray<string> =>
  header === null || header === undefined
    ? []
    : Arr.map(
        Arr.filter(Arr.map(Str.split(header, ","), weighTag), isAcceptable).sort(
          (a, b) => b.quality - a.quality || a.order - b.order,
        ),
        (e) => e.tag,
      );

/**
 * The Locale an `Accept-Language` header prefers most (q-values respected, ties in header
 * order), else `DEFAULT_LOCALE`. Web SSR and the server resolve request locales with this; for
 * another fallback use `negotiateLocale(parseAcceptLanguage(header), fallback)`.
 */
export const localeFromAcceptLanguage = (header: string | null | undefined): Locale =>
  negotiateLocale(parseAcceptLanguage(header));
