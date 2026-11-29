/**
 * §435 trade-register line for natural persons not registered in the Commercial Register.
 *
 * Stored as plain text on Issuing Entity (prefilled from ARES or entered manually), and
 * localized per document language when either standard wording is used so a single contractor
 * workspace can issue both Czech and English invoices cleanly.
 */
import * as Fn from "effect/Function";
import * as Str from "effect/String";
import type { Locale } from "./vocabulary";

export const TRADE_REGISTER_ENTRY: Readonly<Record<Locale, string>> = {
  cs: "Fyzická osoba zapsaná v živnostenském rejstříku.",
  en: "Natural person registered in the Trade Register.",
};

const stripTrailingDot = (value: string): string =>
  Str.endsWith(".")(value) ? Str.slice(0, -1)(value) : value;

const STANDARD_TRADE_REGISTER: ReadonlySet<string> = new Set([
  stripTrailingDot(TRADE_REGISTER_ENTRY.cs),
  stripTrailingDot(TRADE_REGISTER_ENTRY.en),
]);

/**
 * Localizes the standard §435 trade-register line to `language`, keeping Commercial Register
 * file marks and any custom wording verbatim. Blank values normalize to `null`.
 */
export const localizeRegisterEntry: {
  (language: Locale): (entry: string | null) => string | null;
  (entry: string | null, language: Locale): string | null;
} = Fn.dual(2, (entry: string | null, language: Locale): string | null => {
  if (entry === null) return null;
  const trimmed = Str.trim(entry);
  if (trimmed === "") return null;
  return STANDARD_TRADE_REGISTER.has(stripTrailingDot(trimmed))
    ? TRADE_REGISTER_ENTRY[language]
    : trimmed;
});
