/**
 * §435 trade-register line for natural persons not registered in the Commercial Register.
 *
 * Stored as plain text on Issuing Entity (prefilled from ARES or entered manually), and
 * localized per document language when either standard wording is used so a single contractor
 * workspace can issue invoices in every document language cleanly.
 */
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { Localized } from "./locale";
import { LOCALES, type Locale } from "./vocabulary";

export const TRADE_REGISTER_ENTRY: Localized<string> = {
  cs: "Fyzická osoba zapsaná v živnostenském rejstříku.",
  en: "Natural person registered in the Trade Register.",
  pl: "Osoba fizyczna wpisana do rejestru działalności gospodarczej.",
  sk: "Fyzická osoba zapísaná v živnostenskom registri.",
  uk: "Фізична особа, зареєстрована в реєстрі підприємницької діяльності.",
  vi: "Cá nhân đã đăng ký trong sổ đăng ký kinh doanh.",
};

/** Structured §435 register line: standard trade-register wording or verbatim custom text. */
export const RegisterEntry = Schema.Union([
  Schema.TaggedStruct("TradeRegister", {}),
  Schema.TaggedStruct("Custom", { text: Schema.String }),
]);
export type RegisterEntry = typeof RegisterEntry.Type;

const stripTrailingDot = (value: string): string =>
  Str.endsWith(".")(value) ? Str.slice(0, -1)(value) : value;

const STANDARD_TRADE_REGISTER: ReadonlySet<string> = new Set(
  Arr.map(LOCALES, (locale) => stripTrailingDot(TRADE_REGISTER_ENTRY[locale])),
);

/** Parses a stored or registry §435 line into the structured `RegisterEntry` union. */
export const parseRegisterEntry = (raw: string | null): RegisterEntry | null => {
  if (raw === null) return null;
  const trimmed = Str.trim(raw);
  if (trimmed === "") return null;
  return STANDARD_TRADE_REGISTER.has(stripTrailingDot(trimmed))
    ? { _tag: "TradeRegister" }
    : { _tag: "Custom", text: trimmed };
};

/** Formats a structured `RegisterEntry` for `language`. Blank custom text normalizes to `null`. */
export const formatRegisterEntry: {
  (language: Locale): (entry: RegisterEntry | null) => string | null;
  (entry: RegisterEntry | null, language: Locale): string | null;
} = Fn.dual(2, (entry: RegisterEntry | null, language: Locale): string | null => {
  if (entry === null) return null;
  if (entry._tag === "TradeRegister") return TRADE_REGISTER_ENTRY[language];
  const trimmed = Str.trim(entry.text);
  return trimmed === "" ? null : trimmed;
});

/**
 * Localizes the standard §435 trade-register line to `language`, keeping Commercial Register
 * file marks and any custom wording verbatim. Blank values normalize to `null`.
 */
export const localizeRegisterEntry: {
  (language: Locale): (entry: string | null) => string | null;
  (entry: string | null, language: Locale): string | null;
} = Fn.dual(2, (entry: string | null, language: Locale): string | null =>
  formatRegisterEntry(parseRegisterEntry(entry), language),
);
