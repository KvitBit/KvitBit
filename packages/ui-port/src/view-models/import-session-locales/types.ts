import type { Locale } from "../../i18n/locale";
import type { PLURAL_SLOTS } from "../../i18n/types";
import type { EnImportSessionCatalog } from "./en";

type PluralSlot<L extends Locale> = (typeof PLURAL_SLOTS)[L][number];

type SessionPlural<L extends Locale> = { readonly [S in PluralSlot<L>]: string };
export type AnySessionPlural = Partial<Record<Intl.LDMLPluralRule, string>>;

type MapLocaleCatalog<L extends Locale, T> = T extends string
  ? string
  : T extends { readonly one: string; readonly other: string }
    ? SessionPlural<L>
    : { readonly [K in keyof T]: MapLocaleCatalog<L, T[K]> };

type MapAnyCatalog<T> = T extends string
  ? string
  : T extends { readonly one: string; readonly other: string }
    ? AnySessionPlural
    : { readonly [K in keyof T]: MapAnyCatalog<T[K]> };

/** Every locale catalog matches `en.ts` key-for-key, with its CLDR plural slots. */
export type ImportSessionLocaleCatalog<L extends Locale> = MapLocaleCatalog<
  L,
  EnImportSessionCatalog
>;

/** Supertype accepted across every locale's catalog for runtime lookup. */
export type ImportSessionCatalog = MapAnyCatalog<EnImportSessionCatalog>;
