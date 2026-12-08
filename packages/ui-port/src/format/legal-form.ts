import type { Localized } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import type { Locale } from "../i18n/locale";
import { cs } from "./legal-forms/cs";
import { en, type LegalFormTable } from "./legal-forms/en";
import { pl } from "./legal-forms/pl";
import { sk } from "./legal-forms/sk";
import { uk } from "./legal-forms/uk";
import { vi } from "./legal-forms/vi";

const tables: Localized<LegalFormTable> = { cs, en, pl, sk, uk, vi };

/** Czech Statistical Office legal-form codes with their label in every locale. */
export const legalFormLabels: ReadonlyMap<string, Localized<string>> = new Map(
  Arr.map(Rec.keys(en), (code) => [code, Rec.map(tables, (table) => table[code])] as const),
);

export const legalFormLabel: {
  (locale: Locale): (value: string | null | undefined) => string | null;
  (value: string | null | undefined, locale: Locale): string | null;
} = Fn.dual(2, (value: string | null | undefined, locale: Locale): string | null => {
  const trimmed = Str.trim(value ?? "");
  return trimmed === "" || trimmed === "000"
    ? null
    : (legalFormLabels.get(trimmed)?.[locale] ?? trimmed);
});

export const legalFormHint: {
  (locale: Locale): (value: string) => string | undefined;
  (value: string, locale: Locale): string | undefined;
} = Fn.dual(
  2,
  (value: string, locale: Locale): string | undefined =>
    legalFormLabels.get(Str.trim(value))?.[locale],
);
