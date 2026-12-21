/**
 * Palette copy lookup across all 6 UI locales (`cs`, `en`, `pl`, `sk`, `uk`, `vi`).
 * Search matches the active locale plus English and Czech fallback keywords.
 */

import type { Locale, Localized } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

import { commands as csCommands, palette as csPalette } from "../i18n/catalog/cs/commands";
import {
  type CommandCopy,
  commands as enCommands,
  palette as enPalette,
} from "../i18n/catalog/en/commands";
import { commands as plCommands, palette as plPalette } from "../i18n/catalog/pl/commands";
import { commands as skCommands, palette as skPalette } from "../i18n/catalog/sk/commands";
import { commands as ukCommands, palette as ukPalette } from "../i18n/catalog/uk/commands";
import { commands as viCommands, palette as viPalette } from "../i18n/catalog/vi/commands";
import type { CommandId } from "./types";

export type PaletteTextKey = keyof typeof enPalette;

/** Secondary languages searched alongside the active UI locale for cross-language discovery. */
export const fallbackCopyLocales = (locale: Locale): ReadonlyArray<Locale> => {
  if (locale === "cs") return ["en"];
  if (locale === "en") return ["cs"];
  return ["en", "cs"];
};

export const COMMAND_COPY: Localized<Readonly<Record<CommandId, CommandCopy>>> = {
  cs: csCommands,
  en: enCommands,
  pl: plCommands,
  sk: skCommands,
  uk: ukCommands,
  vi: viCommands,
};

export const PALETTE_TEXT: Localized<Readonly<Record<PaletteTextKey, string>>> = {
  cs: csPalette,
  en: enPalette,
  pl: plPalette,
  sk: skPalette,
  uk: ukPalette,
  vi: viPalette,
};

export const commandCopy: {
  (locale: Locale): (id: CommandId) => CommandCopy;
  (id: CommandId, locale: Locale): CommandCopy;
} = Fn.dual(2, (id: CommandId, locale: Locale): CommandCopy => COMMAND_COPY[locale][id]);

/** Palette text with `{name}` placeholders filled in. */
export const paletteText = (
  locale: Locale,
): ((key: PaletteTextKey, params?: Readonly<Record<string, string>>) => string) => {
  const text = PALETTE_TEXT[locale];
  return (key, params = {}) =>
    // Split and join, not replaceAll: a value such as "$&" must stay literal.
    Arr.reduce(Rec.toEntries(params), text[key], (filled, [name, value]) =>
      Arr.join(Str.split(`{${name}}`)(filled), value),
    );
};

/** Every command id, from the English source. */
export const COMMAND_IDS: ReadonlyArray<CommandId> = Rec.keys(enCommands);
