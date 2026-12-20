import { expect, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import {
  canImportData,
  type ImportSelection,
  importCopy,
  importGuide,
  importProviders,
  importReport,
  importWarningReason,
  isSkippedImportItem,
  toggleImportCategory,
} from "../../src/view-models";

test("canImportData delegates to unified roleCan policy for import.run", () => {
  expect(canImportData("owner")).toBe(true);
  expect(canImportData("admin")).toBe(true);
  expect(canImportData("member")).toBe(false);
  expect(canImportData("accountant")).toBe(false);
  expect(canImportData(null)).toBe(false);
  expect(canImportData(undefined)).toBe(false);
  expect(canImportData("unknown")).toBe(false);
});

test("importProviders use local monograms with no third-party favicon URLs or English fallback on other", () => {
  expect(Arr.every(importProviders, (provider) => !("favicon" in provider))).toBe(true);
  const named = Arr.filter(importProviders, (provider) => provider.id !== "other");
  const other = Arr.filter(importProviders, (provider) => provider.id === "other");
  expect(named.length).toBeGreaterThan(0);
  expect(Arr.every(named, (provider) => provider.name !== null && provider.name.length > 0)).toBe(
    true,
  );
  expect(
    Arr.every(named, (provider) => provider.monogram !== null && provider.monogram.length > 0),
  ).toBe(true);
  expect(other).toEqual([{ id: "other", name: null, monogram: null }]);
});

test("turning off contacts removes dependent documents and payments", () => {
  const selection: ImportSelection = {
    contacts: true,
    documents: true,
    payments: true,
    expenses: false,
  };
  expect(toggleImportCategory(selection, "contacts")).toEqual({
    contacts: false,
    documents: false,
    payments: false,
    expenses: false,
  });
  expect(toggleImportCategory({ ...selection, expenses: true }, "contacts")).toEqual({
    contacts: false,
    documents: false,
    payments: true,
    expenses: true,
  });
});

test("import report localizes reasons and quotes untrusted spreadsheet cells", () => {
  const report = importReport(
    [
      {
        entity: "document",
        externalId: '=HYPERLINK("https://example.test")',
        contactName: 'Novák, "a syn"',
        code: "document.empty_lines",
        message: "Missing line items",
      },
    ],
    "cs",
  );
  expect(report).toBe(
    `"Číslo dokladu","Kontakt","Datum","Celkem","Důvod"\r\n"'=HYPERLINK(""https://example.test"")","Novák, ""a syn""","","","Chybí položky dokladu"`,
  );
});

const warning = (code: string) => ({
  entity: "document" as const,
  externalId: "x",
  code,
  message: "server text",
});

test("import copy, guides and warning reasons exist and differ for every locale", () => {
  const titles = Arr.map(LOCALES, (locale) => importCopy(locale).title);
  expect(new Set(titles).size).toBe(LOCALES.length);
  for (const locale of LOCALES) {
    const copy = importCopy(locale);
    for (const value of Arr.filter(Rec.values(copy), Predicate.isString))
      expect(Str.trim(value)).not.toBe("");
    expect(copy.skipped(3)).toContain("3");
    expect(copy.exportFrom("Fakturoid")).toContain("Fakturoid");
    for (const { id } of importProviders)
      for (const step of importGuide(locale, id)) expect(step).not.toBe("");
    expect(importWarningReason(warning("unknown.code"), locale)).toBe("unknown.code");
  }
  const reasons = Arr.map(LOCALES, (locale) =>
    importWarningReason(warning("vat.historical_rate"), locale),
  );
  expect(new Set(reasons).size).toBe(LOCALES.length);
  expect(importGuide("fakturoid")("pl")[0]).toContain("Kontakty → Exportovat");
});

test("rejected rows count as skipped and identify the failing field in the report", () => {
  const row = { ...warning("import.invalid"), message: "vat (vat_total_mismatch)" };
  expect(isSkippedImportItem(row)).toBe(true);
  expect(importReport([row], "en")).toContain("Invalid data — vat (vat_total_mismatch)");
});
