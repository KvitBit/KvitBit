import { expect, test } from "bun:test";
import * as Schema from "effect/Schema";
import { byLocale, isLocale, type Localized, parseLocale } from "../src/locale";
import { LOCALES, Locale } from "../src/vocabulary";

test("LOCALES is the Locale schema's literal set", () => {
  expect([...LOCALES]).toEqual(["cs", "en", "pl", "sk", "uk", "vi"]);
  expect([...Locale.literals]).toEqual([...LOCALES]);
  for (const locale of LOCALES) expect(Schema.is(Locale)(locale)).toBe(true);
  expect(Schema.is(Locale)("de")).toBe(false);
});

test("byLocale picks the entry for each Locale, data-first and data-last", () => {
  const names: Localized<string> = {
    cs: "Čeština",
    en: "English",
    pl: "Polski",
    sk: "Slovenčina",
    uk: "Українська",
    vi: "Tiếng Việt",
  };
  for (const locale of LOCALES) {
    expect(byLocale(locale, names)).toBe(names[locale]);
    expect(byLocale(names)(locale)).toBe(names[locale]);
  }
});

test("isLocale accepts exactly the supported codes", () => {
  for (const locale of LOCALES) expect(isLocale(locale)).toBe(true);
  for (const value of ["", "CS", "cz", "de", "en-GB", " pl"]) {
    expect(isLocale(value)).toBe(false);
  }
});

test.each([
  ["pl", "pl"],
  [" SK ", "sk"],
  ["uk-UA", "uk"],
  ["vi_VN", "vi"],
  ["EN-gb", "en"],
  ["cs-CZ", "cs"],
  ["cz", undefined],
  ["de-DE", undefined],
  ["", undefined],
  ["-cs", undefined],
] as const)("parseLocale(%p) is %p", (value, expected) => {
  expect(parseLocale(value)).toBe(expected);
});
