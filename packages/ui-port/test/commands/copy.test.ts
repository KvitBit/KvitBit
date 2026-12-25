import { describe, expect, test } from "bun:test";
import { LOCALES, type Localized } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

import {
  COMMAND_COPY,
  COMMAND_IDS,
  commandCopy,
  fallbackCopyLocales,
  PALETTE_TEXT,
  type PaletteTextKey,
  paletteText,
} from "../../src/commands";

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

const placeholders = (value: string): ReadonlyArray<string> =>
  [...new Set(Arr.map([...Str.matchAll(PLACEHOLDER)(value)], (match) => match[1] ?? ""))].sort(
    Order.String,
  );

const FOREIGN_LETTERS: Localized<string> = {
  cs: "",
  en: "",
  pl: "ěřů",
  sk: "ěřů",
  uk: "ыэъё",
  vi: "",
};

const PALETTE_KEYS: ReadonlyArray<PaletteTextKey> = Rec.keys(PALETTE_TEXT.en);

describe("command copy", () => {
  test("all 6 locales cover every CommandId and PaletteTextKey with matching placeholders", () => {
    expect(Rec.keys(COMMAND_COPY).sort(Order.String)).toEqual([...LOCALES].sort(Order.String));
    expect(Rec.keys(PALETTE_TEXT).sort(Order.String)).toEqual([...LOCALES].sort(Order.String));

    for (const locale of LOCALES) {
      expect(Rec.keys(COMMAND_COPY[locale]).sort(Order.String)).toEqual(
        [...COMMAND_IDS].sort(Order.String),
      );
      expect(Rec.keys(PALETTE_TEXT[locale]).sort(Order.String)).toEqual(
        [...PALETTE_KEYS].sort(Order.String),
      );

      for (const id of COMMAND_IDS) {
        const entry = commandCopy(id, locale);
        expect(Str.trim(entry.title).length).toBeGreaterThan(0);
        expect(Str.trim(entry.keywords).length).toBeGreaterThan(0);
      }

      for (const key of PALETTE_KEYS) {
        const value = PALETTE_TEXT[locale][key];
        expect(Str.trim(value).length).toBeGreaterThan(0);
        expect(placeholders(value)).toEqual(placeholders(PALETTE_TEXT.en[key]));
      }
    }
  });

  test("each locale carries native command translations without foreign-script leaks", () => {
    expect(commandCopy("nav.documents", "pl").title).toBe("Przejdź do dokumentów");
    expect(commandCopy("nav.documents", "sk").title).toBe("Prejsť na doklady");
    expect(commandCopy("nav.documents", "uk").title).toBe("Перейти до документів");
    expect(commandCopy("nav.documents", "vi").title).toBe("Đi tới chứng từ");

    for (const locale of LOCALES) {
      const combined = Str.toLowerCase(
        Arr.join(
          [
            ...Arr.flatMap(COMMAND_IDS, (id) => {
              const c = commandCopy(id, locale);
              // Locale switcher labels name each language natively (e.g. Čeština).
              return Str.startsWith("ui.locale.")(id) ? [c.keywords] : [c.title, c.keywords];
            }),
            ...Arr.map(PALETTE_KEYS, (key) => PALETTE_TEXT[locale][key]),
          ],
          " ",
        ),
      );
      for (const forbidden of FOREIGN_LETTERS[locale]) {
        expect(combined).not.toContain(forbidden);
      }
    }
  });

  test("fallback search locales pair Czech and English, and include both for other locales", () => {
    expect(fallbackCopyLocales("cs")).toEqual(["en"]);
    expect(fallbackCopyLocales("en")).toEqual(["cs"]);
    for (const locale of ["pl", "sk", "uk", "vi"] as const) {
      expect(fallbackCopyLocales(locale)).toEqual(["en", "cs"]);
    }
  });

  test("placeholders take values literally, including replacement patterns", () => {
    const text = paletteText("en");
    expect(text("palette.empty", { query: "$& $1 $$" })).toBe("Nothing matches “$& $1 $$”");
    expect(text("palette.entity.switchTo", { name: "Acme" })).toBe("Switch to Acme");
    expect(paletteText("pl")("palette.entity.switchTo", { name: "Acme" })).toBe("Przełącz na Acme");
    expect(paletteText("uk")("palette.entity.switchTo", { name: "Acme" })).toBe(
      "Перемкнутися на Acme",
    );
    expect(paletteText("vi")("palette.entity.switchTo", { name: "Acme" })).toBe("Chuyển sang Acme");
  });
});
