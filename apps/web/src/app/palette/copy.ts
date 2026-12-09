/**
 * The palette chrome's own copy (the command titles and section names live in
 * `@kvitbit/ui-port/commands`). Czech and English, like the rest of the palette.
 */

import { type CopyLocale, copyLocale } from "@kvitbit/ui-port/commands";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

import type { Locale } from "../prefs";

const en = {
  title: "Command palette",
  trigger: "Search",
  triggerLabel: "Search and run commands",
  results: "{count} results",
  oneResult: "1 result",
  noResults: "No results",
  noActions: "Nothing to do with this record yet",
  running: "Running…",
  done: "Done",
  cancel: "Cancel",
  paramPrompt: "Type {label} and press Enter",
  paramMissing: "Fill in {label} first",
  workspace: "Workspace",
  pendingRecord: "This record is waiting to sync",
  close: "Close",
  feedbackUnavailable: "Feedback is not turned on for this account",
} as const;

type Key = keyof typeof en;

const cs: Readonly<Record<Key, string>> = {
  title: "Paleta příkazů",
  trigger: "Hledat",
  triggerLabel: "Hledat a spouštět příkazy",
  results: "Výsledků: {count}",
  oneResult: "1 výsledek",
  noResults: "Žádné výsledky",
  noActions: "S tímto záznamem zatím nelze nic dělat",
  running: "Probíhá…",
  done: "Hotovo",
  cancel: "Zrušit",
  paramPrompt: "Zadejte {label} a stiskněte Enter",
  paramMissing: "Nejdřív vyplňte {label}",
  workspace: "Pracovní prostor",
  pendingRecord: "Záznam čeká na synchronizaci",
  close: "Zavřít",
  feedbackUnavailable: "Zpětná vazba není pro tento účet zapnutá",
};

const TEXT: Readonly<Record<CopyLocale, Readonly<Record<Key, string>>>> = { cs, en };

/** Chrome text with `{name}` placeholders filled in (split and join keep `$&` literal). */
export const chrome =
  (locale: Locale) =>
  (key: Key, params: Readonly<Record<string, string>> = {}): string =>
    Arr.reduce(Rec.toEntries(params), TEXT[copyLocale(locale)][key], (filled, [name, value]) =>
      Arr.join(Str.split(`{${name}}`)(filled), value),
    );
