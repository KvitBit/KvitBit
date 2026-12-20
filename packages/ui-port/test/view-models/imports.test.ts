import { expect, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import {
  classifyImportStatusError,
  decodePendingImport,
  describeImportOutcome,
  encodePendingImport,
  type ImportSelection,
  type ImportStatusView,
  importCopy,
  importGuide,
  importOutcomeCopy,
  importProviders,
  importReport,
  importWarningReason,
  isImportConfirmedComplete,
  isSkippedImportItem,
  pendingImportStorageKey,
  toggleImportCategory,
} from "../../src/view-models";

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

const emptyCounts = {
  selected: 0,
  fulfilled: 0,
  skipped: 0,
  blocked: 0,
  stopped: 0,
  pending: 0,
  inProgress: 0,
};

const sampleStatus = (overrides: Partial<ImportStatusView> = {}): ImportStatusView => ({
  selected: 2,
  fulfilled: 1,
  skipped: 0,
  blocked: 0,
  stopped: 1,
  pending: 0,
  inProgress: 0,
  state: "stopped",
  reference: "req-stop-1",
  attemptId: "att-stop-1",
  action: "support",
  committed: 1,
  created: 1,
  skipReasons: [],
  unknown: 0,
  replayed: 0,
  matched: 0,
  byKind: {
    contact: emptyCounts,
    document: { ...emptyCounts, selected: 1, stopped: 1 },
    expense: emptyCounts,
    payment: emptyCounts,
  },
  operation: "document.edit",
  reason: "duplicate_number",
  lastConfirmed: "document.issue",
  failureClass: "Conflict",
  updatedAt: "2026-12-20T12:00:00.000Z",
  ...overrides,
});

test("pending import recovery record round-trips without storing file payloads", () => {
  const key = pendingImportStorageKey({ workspaceId: "ws-1", userId: "usr-1" });
  expect(key).toBe("kvitbit:import-recovery:usr-1:ws-1");
  expect(pendingImportStorageKey({ workspaceId: "ws-1" })).toBe("kvitbit:import-recovery:ws-1");

  const record = {
    handle: "handle-123",
    provider: "fakturoid" as const,
    include: { contacts: true, documents: true, payments: false, expenses: false },
    phase: "submitted" as const,
    updatedAt: "2026-12-20T12:00:00.000Z",
    reference: "req-stop-1",
    delivery: "transport_failure" as const,
    status: sampleStatus(),
  };
  const encoded = encodePendingImport(record);
  expect(Option.flatMap(encoded, decodePendingImport)).toEqual(Option.some(record));
  expect(decodePendingImport("not-json")).toEqual(Option.none());
});

test("describeImportOutcome distinguishes conflicts, outages, uncertainty and pre-admission failures in CS and EN", () => {
  const conflictEn = describeImportOutcome(
    {
      status: sampleStatus(),
      handle: "h-1",
      requestId: "req-stop-1",
      delivery: "response_received",
      statusLookupError: null,
      recovered: false,
    },
    "en",
  );
  const outageCs = describeImportOutcome(
    {
      status: sampleStatus({
        state: "unresolved",
        action: "reconcile",
        reason: "database",
        unknown: 1,
        stopped: 0,
        inProgress: 1,
      }),
      handle: "h-2",
      requestId: "req-503",
      delivery: "transport_failure",
      statusLookupError: null,
      recovered: true,
    },
    "cs",
  );

  expect(conflictEn.title).toBe("Import stopped");
  expect(conflictEn.reasonText).toContain("Duplicate document number");
  expect(conflictEn.operationText).toBe("Update document number");
  expect(conflictEn.lastConfirmedText).toBe("Issue document");
  expect(conflictEn.actionText).toContain("Do not upload or email your export file");
  expect(conflictEn.reference).toBe("req-stop-1");
  expect(conflictEn.attemptId).toBe("att-stop-1");
  expect(
    Option.getOrUndefined(Arr.findFirst(conflictEn.counts, (c) => c.key === "committed"))?.count,
  ).toBe(1);
  expect(
    Option.getOrUndefined(Arr.findFirst(conflictEn.counts, (c) => c.key === "stopped"))?.count,
  ).toBe(1);
  expect(Arr.findFirst(conflictEn.counts, (c) => c.key === "skipped")).toEqual(Option.none());

  expect(outageCs.title).toBe("Výsledek importu není potvrzen");
  expect(outageCs.reasonText).toContain("Databáze je dočasně nedostupná");
  expect(outageCs.uncertaintyText).toContain("1");
  expect(outageCs.recoveredNotice).toContain("po restartu");
  expect(outageCs.deliveryText).toContain("Odpojení nezruší práci");
  expect(outageCs.canCheckStatus).toBe(true);

  const preAdmission = describeImportOutcome(
    {
      status: null,
      handle: null,
      requestId: "req-pre-403",
      delivery: "response_received",
      statusLookupError: null,
      fallbackReason: "forbidden",
      recovered: false,
    },
    "en",
  );
  expect(preAdmission.title).toBe("Import did not start");
  expect(preAdmission.actionText).toContain("No changes were saved");
  expect(preAdmission.canCheckStatus).toBe(false);
  expect(preAdmission.reference).toBe("req-pre-403");

  const completed = sampleStatus({
    state: "completed",
    action: "done",
    stopped: 0,
    fulfilled: 2,
    unknown: 0,
  });
  expect(isImportConfirmedComplete(completed)).toBe(true);
  expect(isImportConfirmedComplete(sampleStatus({ state: "completed", unknown: 1 }))).toBe(false);
  expect(classifyImportStatusError("Forbidden")).toBe("forbidden");
  expect(classifyImportStatusError("Offline")).toBe("transport");
  expect(classifyImportStatusError("Unavailable")).toBe("unavailable");

  for (const locale of LOCALES) {
    const outcomeCopy = importOutcomeCopy(locale);
    expect(Str.trim(outcomeCopy.checkStatus)).not.toBe("");
    expect(Str.trim(outcomeCopy.noExportUploadNotice)).not.toBe("");
    expect(Str.trim(outcomeCopy.actions.support)).not.toBe("");
    expect(Str.trim(outcomeCopy.delivery.transport_failure)).not.toBe("");
  }
});
