import { expect, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import {
  canImportData,
  classifyImportStatusError,
  correctionPredecessorOf,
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
  sanitizePendingImportStatus,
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

test("pending import recovery record round-trips scoped by user+workspace without private warnings", () => {
  const key = pendingImportStorageKey({ workspaceId: "ws-1", userId: "usr-1" });
  expect(key).toBe("kvitbit:import-recovery:usr-1:ws-1");
  expect(pendingImportStorageKey({ workspaceId: "ws-1", userId: "usr-2" })).toBe(
    "kvitbit:import-recovery:usr-2:ws-1",
  );

  const privateWarning = {
    entity: "document" as const,
    externalId: "inv-secret-99",
    documentNumber: "FV-PRIVATE-99",
    contactName: "Private Client s.r.o.",
    date: "2026-12-01",
    total: "99000 CZK",
    code: "document.unsupported_type",
    message: "Unsupported document type",
  };
  const statusWithWarnings = sampleStatus({ warnings: [privateWarning] });
  const sanitized = sanitizePendingImportStatus(statusWithWarnings);
  expect("warnings" in sanitized).toBe(false);

  const record = {
    handle: "handle-123",
    provider: "fakturoid" as const,
    include: { contacts: true, documents: true, payments: false, expenses: false },
    phase: "submitted" as const,
    updatedAt: "2026-12-20T12:00:00.000Z",
    reference: "req-stop-1",
    delivery: "transport_failure" as const,
    status: sanitized,
  };
  const encoded = encodePendingImport(record);
  const encodedJson = Option.getOrThrow(encoded);
  expect(encodedJson).not.toContain("warnings");
  expect(encodedJson).not.toContain("FV-PRIVATE-99");
  expect(encodedJson).not.toContain("Private Client");
  expect(Option.flatMap(encoded, decodePendingImport)).toEqual(Option.some(record));
  expect(decodePendingImport("not-json")).toEqual(Option.none());
});

test("outcome view keeps lookup handles private, allows status check with no reference, and suppresses revoked data", () => {
  const missingRef = describeImportOutcome(
    {
      status: null,
      handle: "private-handle-secret",
      requestId: null,
      delivery: "transport_failure",
      statusLookupError: "unavailable",
      recovered: false,
    },
    "en",
  );
  expect(missingRef.reference).toBeNull();
  expect(missingRef.attemptId).toBeNull();
  expect(missingRef.canCheckStatus).toBe(true);

  const handleEchoed = describeImportOutcome(
    {
      status: sampleStatus({ reference: "private-handle-secret", attemptId: "att-1" }),
      handle: "private-handle-secret",
      requestId: "private-handle-secret",
      delivery: "response_received",
      statusLookupError: null,
      recovered: false,
    },
    "en",
  );
  expect(handleEchoed.reference).toBeNull();
  expect(handleEchoed.canCheckStatus).toBe(true);

  expect(classifyImportStatusError("Unauthorized")).toBe("forbidden");
  const revoked = describeImportOutcome(
    {
      status: sampleStatus({ reference: "req-secret", attemptId: "att-secret", committed: 4 }),
      handle: "private-handle-secret",
      requestId: "req-secret",
      delivery: "transport_failure",
      statusLookupError: "forbidden",
      fallbackReason: "duplicate_number",
      recovered: true,
    },
    "en",
  );
  expect(revoked.reference).toBeNull();
  expect(revoked.attemptId).toBeNull();
  expect(revoked.counts).toEqual([]);
  expect(revoked.operationText).toBeNull();
  expect(revoked.lastConfirmedText).toBeNull();
  expect(revoked.reasonText).toBeNull();
  expect(revoked.deliveryText).toBeNull();
  expect(revoked.uncertaintyText).toBeNull();
  expect(revoked.recoveredNotice).toBeNull();
  expect(revoked.canCheckStatus).toBe(false);
  expect(revoked.showSupportNote).toBe(false);
  expect(revoked.lookupErrorText).toContain("permission");

  const finalization = describeImportOutcome(
    {
      status: sampleStatus({ phase: "finalization", operation: "import.finalize" }),
      handle: "h-fin",
      requestId: "req-fin",
      delivery: "response_received",
      statusLookupError: null,
      recovered: false,
    },
    "cs",
  );
  expect(finalization.operationText).toBe("Dokončení importu");

  expect(correctionPredecessorOf(sampleStatus({ state: "stopped", attemptId: "att-1" }))).toBe(
    "att-1",
  );
  expect(correctionPredecessorOf(sampleStatus({ state: "completed", attemptId: "att-2" }))).toBe(
    "att-2",
  );
  expect(
    correctionPredecessorOf(sampleStatus({ state: "running", attemptId: "att-3" })),
  ).toBeNull();
  expect(
    correctionPredecessorOf(sampleStatus({ state: "unresolved", attemptId: "att-4" })),
  ).toBeNull();
  expect(
    correctionPredecessorOf(sampleStatus({ state: "prepared", attemptId: "att-5" })),
  ).toBeNull();
  expect(correctionPredecessorOf(null)).toBeNull();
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
    expect(Str.trim(outcomeCopy.forbiddenAction)).not.toBe("");
    expect(Str.trim(outcomeCopy.startCorrection)).not.toBe("");
    expect(Str.trim(outcomeCopy.correctionNotice)).not.toBe("");
    expect(Str.trim(outcomeCopy.actions.support)).not.toBe("");
    expect(Str.trim(outcomeCopy.delivery.transport_failure)).not.toBe("");
    expect(
      Rec.get(outcomeCopy.reasons, "local_storage").pipe(Option.getOrThrow, Str.trim),
    ).not.toBe("");
    expect(
      Rec.get(outcomeCopy.operations, "import.finalize").pipe(Option.getOrThrow, Str.trim),
    ).not.toBe("");
  }
});

test("uncertain writes cannot start corrections, even on a stopped attempt", () => {
  expect(correctionPredecessorOf(sampleStatus({ unknown: 1 }))).toBeNull();
  expect(correctionPredecessorOf(sampleStatus({ action: "reconcile" }))).toBeNull();
});

test("completion distinguishes fulfilled items from new records, matches and replays", () => {
  const result = describeImportOutcome(
    {
      status: sampleStatus({
        state: "completed",
        action: "done",
        selected: 2,
        fulfilled: 2,
        stopped: 0,
        committed: 0,
        created: 0,
        matched: 1,
        replayed: 1,
      }),
      handle: null,
      requestId: null,
      delivery: "response_received",
      statusLookupError: null,
      recovered: false,
    },
    "en",
  );
  expect(result.counts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: "committed", count: 0 }),
      expect.objectContaining({ key: "created", count: 0, label: "New records" }),
      expect.objectContaining({ key: "fulfilled", count: 2 }),
      expect.objectContaining({ key: "matched", count: 1 }),
      expect.objectContaining({ key: "replayed", count: 1 }),
    ]),
  );
});
