/**
 * Palette copy lookup. The palette ships Czech and English: Slovak reads Czech, every other
 * locale reads English. Search uses both languages whatever the UI locale.
 */

import type { Locale } from "@kvitbit/domain/contract";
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
import type { CommandId } from "./types";

export type CopyLocale = "cs" | "en";
export type PaletteTextKey = keyof typeof enPalette;

export const copyLocale = (locale: Locale): CopyLocale =>
  locale === "cs" || locale === "sk" ? "cs" : "en";

/** The other palette language, searched as an alternative title. */
export const otherCopyLocale = (locale: CopyLocale): CopyLocale => (locale === "cs" ? "en" : "cs");

const COMMAND_COPY: Readonly<Record<CopyLocale, Readonly<Record<CommandId, CommandCopy>>>> = {
  cs: csCommands,
  en: enCommands,
};

const PALETTE_TEXT: Readonly<Record<CopyLocale, Readonly<Record<PaletteTextKey, string>>>> = {
  cs: csPalette,
  en: enPalette,
};

export const commandCopy: {
  (locale: CopyLocale): (id: CommandId) => CommandCopy;
  (id: CommandId, locale: CopyLocale): CommandCopy;
} = Fn.dual(2, (id: CommandId, locale: CopyLocale): CommandCopy => COMMAND_COPY[locale][id]);

/** Palette text with `{name}` placeholders filled in. */
export const paletteText = (
  locale: CopyLocale,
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
