import { expect, test } from "bun:test";
import { LOCALES, type Locale } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { legalFormHint, legalFormLabel } from "../../src/format";
import { legalFormLabels } from "../../src/format/legal-form";

const CODE = /^\d{3}$/u;

test.each([null, undefined, "", " \t", "000", " 000 "])(
  "omits an unset legal form (%s)",
  (value) => {
    expect(legalFormLabel(value, "cs")).toBeNull();
    expect(legalFormLabel(value, "en")).toBeNull();
  },
);

test.each([
  ["100", "Podnikající fyzická osoba tuzemská", "Domestic sole trader"],
  ["101", "Fyzická osoba podnikající (OSVČ)", "Sole trader (OSVČ)"],
  [
    "102",
    "Fyzická osoba podnikající dle živnostenského zákona zapsaná v obchodním rejstříku",
    "Sole trader registered in the Commercial Register",
  ],
  [" 112 ", "Společnost s ručením omezeným", "Limited liability company (s.r.o.)"],
  ["121", "Akciová společnost", "Joint-stock company (a.s.)"],
  ["424", "Zahraniční fyzická osoba", "Foreign individual"],
])("localizes legal form %s", (code, cs, en) => {
  expect(legalFormLabel(code, "cs")).toBe(cs);
  expect(legalFormLabel(code, "en")).toBe(en);
  expect(legalFormHint(code, "cs")).toBe(cs);
  expect(legalFormHint(code, "en")).toBe(en);
});

test.each(["999", "s.r.o.", "GmbH", "Akciová společnost"])(
  "preserves an unknown or custom legal form (%s)",
  (value) => {
    expect(legalFormLabel(` ${value} `, "en")).toBe(value);
    expect(legalFormHint(value, "cs")).toBeUndefined();
  },
);

test("only recognized legal forms get editor hints", () => {
  expect(legalFormHint("000", "en")).toBeUndefined();
  expect(legalFormHint(" ", "en")).toBeUndefined();
});

test("every registered code has a label in every locale", () => {
  expect(legalFormLabels.size).toBeGreaterThan(50);
  for (const [code, labels] of legalFormLabels) {
    expect(code).toMatch(CODE);
    for (const locale of LOCALES) {
      expect(Str.trim(labels[locale])).not.toBe("");
      expect(legalFormLabel(code, locale)).toBe(labels[locale]);
      expect(legalFormHint(` ${code} `, locale)).toBe(labels[locale]);
    }
  }
});

test("labels are translated, not left as the cs or en source", () => {
  const sameAs = (locale: Locale, source: Locale): number =>
    Arr.filter([...legalFormLabels.values()], (labels) => labels[locale] === labels[source]).length;
  // A few names are spelled alike in Slovak and Czech (Ústav, Družstvo).
  for (const [locale, source] of [
    ["pl", "cs"],
    ["sk", "cs"],
    ["uk", "cs"],
    ["vi", "en"],
  ] as const)
    expect({ locale, same: sameAs(locale, source) <= 5 }).toEqual({ locale, same: true });
});
