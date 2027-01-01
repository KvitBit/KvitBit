import { expect, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import {
  canImportData,
  hasSelectedImportItems,
  type ImportSelection,
  importCategoryChoices,
  importCopy,
  importGuide,
  importPreviewCounts,
  importProviders,
  importSelectionToStart,
  importWarningReason,
  initialImportSelection,
  isSkippedImportItem,
  pendingImportStorageKey,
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

test("rejected rows count as skipped and identify the failing field", () => {
  const row = { ...warning("import.invalid"), message: "vat (vat_total_mismatch)" };
  expect(isSkippedImportItem(row)).toBe(true);
  expect(importWarningReason(row, "en")).toBe("Invalid data — vat (vat_total_mismatch)");
});

test("the pre-session recovery key stays scoped by user and workspace so cleanup finds it", () => {
  expect(pendingImportStorageKey({ workspaceId: "ws-1", userId: "usr-1" })).toBe(
    "kvitbit:import-recovery:usr-1:ws-1",
  );
});

test("a file whose invoices all need fixing can still be imported", () => {
  const preview = {
    provider: "fakturoid" as const,
    contactsTotal: 0,
    contactsNew: 0,
    contactsMatchedByIco: 0,
    invoicesCount: 0,
    proformasCount: 0,
    paymentsCount: 0,
    expensesCount: 0,
    warnings: [warning("document.missing_date")],
    plan: { contacts: 0, documents: 3, payments: 0, expenses: 0 },
  };
  expect(importPreviewCounts(preview).documents).toBe(3);
  expect(hasSelectedImportItems({ preview, include: initialImportSelection })).toBe(true);
  const include = toggleImportCategory(initialImportSelection, "documents");
  expect(hasSelectedImportItems({ preview, include })).toBe(false);
  const { plan: _, ...before } = preview;
  expect(importPreviewCounts({ ...before, invoicesCount: 2, proformasCount: 1 }).documents).toBe(3);
});

const previewWith = (plan: Readonly<Record<keyof ImportSelection, number>>) => ({
  provider: "fakturoid" as const,
  contactsTotal: plan.contacts,
  contactsNew: plan.contacts,
  contactsMatchedByIco: 0,
  invoicesCount: plan.documents,
  proformasCount: 0,
  paymentsCount: plan.payments,
  expensesCount: plan.expenses,
  warnings: [],
  plan,
});

test("payments need a selected record that the files actually hold", () => {
  const preview = previewWith({ contacts: 1, documents: 1, payments: 1, expenses: 0 });
  for (const category of ["contacts", "documents"] as const) {
    const include = toggleImportCategory(initialImportSelection, category);
    expect(importCategoryChoices({ preview, include }).payments).toEqual({
      count: 1,
      selected: false,
      needs: "records",
    });
    // Without contacts nothing is left to import; without documents the contacts still are.
    expect(hasSelectedImportItems({ preview, include })).toBe(category === "documents");
  }
});

test("payments stay selected while expenses in the files are", () => {
  const preview = previewWith({ contacts: 1, documents: 1, payments: 1, expenses: 1 });
  const include = toggleImportCategory(initialImportSelection, "contacts");
  expect(importSelectionToStart(include)).toEqual({
    contacts: false,
    documents: false,
    payments: true,
    expenses: true,
  });
  const choices = importCategoryChoices({ preview, include });
  expect(choices.documents.needs).toBe("contacts");
  expect(choices.payments.selected).toBe(true);
});

test("an empty category stays in the selection for replacement files without showing as selected", () => {
  const preview = previewWith({ contacts: 0, documents: 2, payments: 0, expenses: 0 });
  const choices = importCategoryChoices({ preview, include: initialImportSelection });
  expect(choices.contacts).toEqual({ count: 0, selected: false, needs: null });
  expect(choices.documents.selected).toBe(true);
  expect(initialImportSelection.expenses).toBe(true);
});

test("turning any category off and on again changes nothing, whatever the files hold", () => {
  const plans = [
    { contacts: 1, documents: 1, payments: 0, expenses: 0 },
    { contacts: 1, documents: 0, payments: 0, expenses: 0 },
    { contacts: 1, documents: 0, payments: 0, expenses: 1 },
    { contacts: 1, documents: 1, payments: 1, expenses: 1 },
  ];
  for (const category of ["contacts", "documents", "payments", "expenses"] as const) {
    const back = Fn.pipe(
      initialImportSelection,
      toggleImportCategory(category),
      toggleImportCategory(category),
    );
    expect(importSelectionToStart(back)).toEqual(initialImportSelection);
    for (const plan of plans) {
      const preview = previewWith(plan);
      expect(importCategoryChoices({ preview, include: back })).toEqual(
        importCategoryChoices({ preview, include: initialImportSelection }),
      );
    }
  }
});

test("turning off expenses keeps the payments of invoices a replacement file may bring", () => {
  const include = toggleImportCategory(initialImportSelection, "expenses");
  expect(importSelectionToStart(include)).toEqual({ ...initialImportSelection, expenses: false });
});

test("an import never starts with a category whose parents were turned off", () => {
  const start = (include: Partial<ImportSelection>) =>
    importSelectionToStart({ ...initialImportSelection, ...include });
  expect(start({ contacts: false }).documents).toBe(false);
  expect(start({ contacts: false, expenses: false }).payments).toBe(false);
  expect(start({ documents: false, expenses: false }).payments).toBe(false);
  expect(start({ payments: false }).payments).toBe(false);
});
