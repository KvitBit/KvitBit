/**
 * Tax identities as EPO wants them: a DIČ is its numeric part without `CZ`, an EU VAT ID is
 * split into the state prefix (`k_stat`) and the number (`c_vat`), and the taxpayer block
 * (`VetaP`) splits the Issuing Entity's name and street into the form's fields.
 */
import type { TaxOfficeCode, TaxSubjectType } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as EffectString from "effect/String";
import type { ReportTaxpayer } from "../source";
import type { XmlAttr } from "./xml";

const VAT_ID_NOISE = /[\s.\-/]/gu;
const VAT_PREFIXED = /^([A-Z]{2})(.+)$/u;
const DIC_DIGITS = /^[0-9]{1,10}$/u;
const STREET_NUMBERS = /^(.*?)\s*(\d{1,6})(?:\s*\/\s*([0-9]{1,3}[a-zA-Z]?))?$/u;
const TRADE_NAME_SEPARATOR = /\s+[-–—]\s+|,/u;
const WHITESPACE_RUN = /\s+/u;
const WHITESPACE = /\s/gu;
const NOT_PHONE = /[^0-9+]/gu;
// ARES právní forma: 100-109 are natural persons in business, other codes legal entities.
const ARES_CODE = /^[0-9]{3}$/u;
const ARES_NATURAL_PERSON = /^10[0-9]$/u;
const NATURAL_PERSON_NAME = /fyzick|natural person|sole trader|osvč/iu;
const LEGAL_ENTITY_NAME =
  /s\.\s?r\.\s?o|a\.\s?s\.|v\.\s?o\.\s?s|k\.\s?s\.|z\.\s?s\.|o\.\s?p\.\s?s|z\.\s?ú\.|společnost|družstvo|spolek|nadace|ústav|gmbh|ltd|inc\b|llc|limited/iu;

/** EU member states by VAT prefix (Greece is `EL`; `XI` is Northern Ireland for goods). */
export const EU_VAT_PREFIXES: ReadonlySet<string> = new Set([
  "AT",
  "BE",
  "BG",
  "CY",
  "CZ",
  "DE",
  "DK",
  "EE",
  "EL",
  "ES",
  "FI",
  "FR",
  "HR",
  "HU",
  "IE",
  "IT",
  "LT",
  "LU",
  "LV",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SE",
  "SI",
  "SK",
  "XI",
]);

/** ISO country → VAT prefix (they differ only for Greece). */
export const vatPrefixOf = (country: string): string => {
  const upper = EffectString.toUpperCase(country);
  return upper === "GR" ? "EL" : upper;
};

export type Origin = "domestic" | "eu" | "third_country";

export const originOf = (country: string): Origin => {
  const prefix = vatPrefixOf(country);
  if (prefix === "CZ") return "domestic";
  return EU_VAT_PREFIXES.has(prefix) ? "eu" : "third_country";
};

export interface VatId {
  /** VAT prefix: `CZ`, `DE`, `EL`, … */
  readonly country: string;
  /** The number without the prefix, spaces, dots or dashes. */
  readonly number: string;
}

/**
 * `CZ 123 456 78` → `{CZ, 12345678}`; `DE123456789` → `{DE, 123456789}`; a bare number takes
 * `fallbackCountry`. Null for an empty or missing value.
 */
export const parseVatId: {
  (fallbackCountry: string): (raw: string | null) => VatId | null;
  (raw: string | null, fallbackCountry: string): VatId | null;
} = Fn.dual(2, (raw: string | null, fallbackCountry: string): VatId | null => {
  if (raw === null) return null;
  const compact = EffectString.toUpperCase(EffectString.replace(VAT_ID_NOISE, "")(raw));
  if (compact === "") return null;
  const prefixed = VAT_PREFIXED.exec(compact);
  if (prefixed?.[1] !== undefined && prefixed[2] !== undefined) {
    return { country: vatPrefixOf(prefixed[1]), number: prefixed[2] };
  }
  return { country: vatPrefixOf(fallbackCountry), number: compact };
});

/** The DIČ's numeric part for `dic`, `dic_odb`, `dic_dod` (`[0-9]{1,10}`); null otherwise. */
export const czechDicNumber = (vatId: VatId | null): string | null =>
  vatId !== null && vatId.country === "CZ" && DIC_DIGITS.test(vatId.number) ? vatId.number : null;

/** Trimmed text cut to `max` characters (code points); undefined when empty. */
export const clip: {
  (max: number): (value: string | null | undefined) => string | undefined;
  (value: string | null | undefined, max: number): string | undefined;
} = Fn.dual(2, (value: string | null | undefined, max: number): string | undefined => {
  const trimmed = value === null || value === undefined ? "" : EffectString.trim(value);
  return trimmed === "" ? undefined : EffectArray.join([...trimmed].slice(0, max), "");
});

export interface StreetParts {
  readonly street: string | undefined;
  /** Číslo popisné (digits only, up to 6). */
  readonly houseNumber: string | undefined;
  /** Číslo orientační (up to 4 characters). */
  readonly orientationNumber: string | undefined;
}

/** `Dlouhá 1234/5a` → street `Dlouhá`, house `1234`, orientation `5a`. */
export const splitStreet = (raw: string | null): StreetParts => {
  const text = raw === null ? "" : EffectString.trim(raw);
  const match = STREET_NUMBERS.exec(text);
  if (match === null) {
    return { street: clip(text, 38), houseNumber: undefined, orientationNumber: undefined };
  }
  return {
    street: clip(match[1], 38),
    houseNumber: match[2],
    orientationNumber: clip(match[3], 4),
  };
};

export interface PersonName {
  readonly title: string | undefined;
  readonly first: string | undefined;
  readonly last: string | undefined;
}

/**
 * `Ing. Jan Novák` → title `Ing.`, first `Jan`, last `Novák`. A trade name after a comma or
 * dash (`Jan Novák - Truhlářství`) is dropped; post-nominal titles (`, Ph.D.`) go with it.
 */
export const splitPersonName = (raw: string): PersonName => {
  const person = EffectString.trim(EffectString.split(TRADE_NAME_SEPARATOR)(raw)[0]);
  const words = EffectArray.filter(EffectString.split(WHITESPACE_RUN)(person), (w) => w !== "");
  const titles = EffectArray.takeWhile(words, EffectString.endsWith("."));
  const names = EffectArray.drop(words, titles.length);
  return {
    title: clip(EffectArray.join(titles, " "), 10),
    first: clip(names[0], 30),
    last: clip(EffectArray.join(EffectArray.drop(names, 1), " "), 36),
  };
};

/** Digits of a Czech postal code (`110 00` → `11000`); other countries keep their form. */
const postalCode = (taxpayer: ReportTaxpayer) =>
  clip(
    EffectString.toUpperCase(taxpayer.country) === "CZ" && taxpayer.postalCode !== null
      ? EffectString.replace(WHITESPACE, "")(taxpayer.postalCode)
      : taxpayer.postalCode,
    10,
  );

const phone = (raw: string | null) =>
  clip(raw === null ? null : EffectString.replace(NOT_PHONE, "")(raw), 14);

/** Name attributes: `jmeno`/`prijmeni`/`titul` for F, `zkrobchjm` for P. */
const nameAttrs = (
  taxpayer: ReportTaxpayer,
  subjectType: TaxSubjectType,
): ReadonlyArray<XmlAttr> => {
  if (subjectType === "P") return [["zkrobchjm", clip(taxpayer.name, 255)]];
  const name = splitPersonName(taxpayer.name);
  return [
    ["jmeno", name.first],
    ["prijmeni", name.last],
    ["titul", name.title],
  ];
};

const addressAttrs = (taxpayer: ReportTaxpayer): ReadonlyArray<XmlAttr> => {
  const street = splitStreet(taxpayer.street);
  return [
    ["ulice", street.street],
    ["c_pop", street.houseNumber],
    ["c_orient", street.orientationNumber],
    ["naz_obce", clip(taxpayer.city, 48)],
    ["psc", postalCode(taxpayer)],
  ];
};

/** The taxpayer's DIČ digits, or null when the Issuing Entity has no Czech DIČ. */
export const taxpayerDic = (taxpayer: ReportTaxpayer | null): string | null =>
  taxpayer === null ? null : czechDicNumber(parseVatId(taxpayer.dic, "CZ"));

export interface VatTaxpayerOptions {
  readonly office: TaxOfficeCode;
  readonly workplace: string | undefined;
  readonly subjectType: TaxSubjectType;
  /** DPHDP3 and DPHKH1 carry `email` / `c_telef`; DPHSHV has neither. */
  readonly contact: boolean;
}

/** `VetaP` of DPHDP3, DPHKH1 and DPHSHV. */
export const vatTaxpayerAttrs: {
  (options: VatTaxpayerOptions): (taxpayer: ReportTaxpayer) => ReadonlyArray<XmlAttr>;
  (taxpayer: ReportTaxpayer, options: VatTaxpayerOptions): ReadonlyArray<XmlAttr>;
} = Fn.dual(
  2,
  (taxpayer: ReportTaxpayer, options: VatTaxpayerOptions): ReadonlyArray<XmlAttr> => [
    ["c_ufo", options.office],
    ["c_pracufo", options.workplace],
    ["dic", taxpayerDic(taxpayer) ?? undefined],
    ["typ_ds", options.subjectType],
    ...nameAttrs(taxpayer, options.subjectType),
    ...addressAttrs(taxpayer),
    ...(options.contact ? contactAttrs(taxpayer) : []),
  ],
);

const contactAttrs = (taxpayer: ReportTaxpayer): ReadonlyArray<XmlAttr> => [
  ["email", clip(taxpayer.email, 255)],
  ["c_telef", phone(taxpayer.phone)],
];

/** `VetaP` of DPFDP7: no `c_ufo` / `typ_ds` (the office is `VetaD.c_ufo_cil`), adds `k_stat`. */
export const dpfoTaxpayerAttrs: {
  (workplace: string | undefined): (taxpayer: ReportTaxpayer) => ReadonlyArray<XmlAttr>;
  (taxpayer: ReportTaxpayer, workplace: string | undefined): ReadonlyArray<XmlAttr>;
} = Fn.dual(
  2,
  (taxpayer: ReportTaxpayer, workplace: string | undefined): ReadonlyArray<XmlAttr> => [
    ["c_pracufo", workplace],
    ["dic", taxpayerDic(taxpayer) ?? undefined],
    ...nameAttrs(taxpayer, "F"),
    ...addressAttrs(taxpayer),
    ["k_stat", clip(EffectString.toUpperCase(taxpayer.country), 2)],
    ...contactAttrs(taxpayer),
  ],
);

/**
 * The person type the Issuing Entity's legal form shows: an ARES code (`101` F, `112` P) or a
 * name (`s.r.o.`, `Akciová společnost`, `Fyzická osoba`). Null when it shows neither.
 */
export const subjectTypeOf = (legalForm: string | null): TaxSubjectType | null => {
  const form = EffectString.trim(legalForm ?? "");
  if (ARES_CODE.test(form)) return ARES_NATURAL_PERSON.test(form) ? "F" : "P";
  if (NATURAL_PERSON_NAME.test(form)) return "F";
  return LEGAL_ENTITY_NAME.test(form) ? "P" : null;
};
