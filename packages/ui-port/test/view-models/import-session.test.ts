import { describe, expect, test } from "bun:test";
import {
  type ImportIssue,
  type ImportReplacePreview,
  type ImportSessionSummary,
  type ImportSessionView,
  PreconditionFailed,
} from "@kvitbit/api-contract";
import {
  Conflict,
  CurrencyCode,
  DocumentId,
  Forbidden,
  IsoDate,
  LOCALES,
  type Money,
  NotFound,
  PaymentId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { UiError } from "../../src/api/errors";
import { formatTime } from "../../src/format";
import { PLURAL_SLOTS } from "../../src/i18n";
import {
  type AmbiguousPaymentIssue,
  buildAmbiguousPaymentResolution,
  buildBulkEditResolutions,
  buildChangeSavedNumberResolution,
  buildEditFieldResolution,
  buildImportSeparatelyResolution,
  buildKeepSavedNumberResolution,
  buildSkipResolution,
  buildUseExistingResolution,
  canAbandonImportSession,
  daysInMonth,
  describeImportSessionError,
  findImportIssue,
  findReplaceableFile,
  type ImportSessionStateValue,
  INITIAL_AMBIGUOUS_PAYMENT_CHOICE,
  type InvalidFieldIssue,
  importIssueId,
  importSessionCatalogs,
  importSessionCopy,
  importSessionPollPolicy,
  importSessionReasonText,
  initBulkSelection,
  isBulkKeySelected,
  isImportSessionActionable,
  isImportSessionActive,
  isImportSessionClosed,
  type NumberTakenIssue,
  nextImportIssue,
  type PossibleDuplicateIssue,
  presentAbandonConfirmation,
  presentAmbiguousPayment,
  presentBulkFieldPreview,
  presentClosedSession,
  presentFileReplacement,
  presentImportSessionListRow,
  presentImportSessionOverview,
  presentImportSessionProgress,
  presentImportSessionScreen,
  presentImportSummary,
  presentInvalidFieldFix,
  presentInvoiceComparison,
  presentSavedNumberIssue,
  presentUnsupportedIssue,
  type SavedNumberIssue,
  selectSessionPlural,
  setAllBulkSelection,
  toggleBulkSelection,
  type UnreadableFileIssue,
  type UnsupportedIssue,
  validateImportFieldValue,
} from "../../src/view-models";

const money = (amount: string, currency: "CZK" | "EUR" | "JPY" = "CZK"): Money => ({
  amount: BigDecimal.fromStringUnsafe(amount),
  currency: CurrencyCode.make(currency),
});

const date = (iso: string) => IsoDate.make(iso);
const uuid = (suffix: string) =>
  `01930000-0000-7000-8000-${Fn.pipe(suffix, Str.padStart(12, "0"))}`;
const docId = (suffix: string) => DocumentId.make(uuid(suffix));
const payId = (suffix: string) => PaymentId.make(uuid(suffix));

const zeroKindCounts = {
  total: 0,
  added: 0,
  matched: 0,
  alreadyRecorded: 0,
  skipped: 0,
  held: 0,
  waiting: 0,
  notImported: 0,
};

const sampleDoc = (
  overrides?: Partial<NumberTakenIssue["imported"]>,
): NumberTakenIssue["imported"] => ({
  id: null,
  number: "FV-2026-042",
  customer: "Studio Lípa",
  issuedOn: date("2026-12-01"),
  dueOn: date("2026-12-15"),
  total: money("12400"),
  vat: money("2152.07"),
  lines: [
    { description: "Design sprint", quantity: "1", unitPrice: "10247.93", ratePercent: "21" },
  ],
  ...overrides,
});

const sampleNumberTaken = (overrides?: Partial<NumberTakenIssue>): NumberTakenIssue => ({
  _tag: "NumberTaken",
  item: {
    key: "document:inv-42",
    kind: "document",
    number: "FV-2026-042",
    name: "Studio Lípa",
    total: money("12400"),
    date: date("2026-12-01"),
  },
  dependents: [
    {
      key: "payment:pay-1",
      kind: "payment",
      number: "FV-2026-042",
      name: "Studio Lípa",
      total: money("5000"),
      date: date("2026-12-04"),
    },
    {
      key: "payment:pay-2",
      kind: "payment",
      number: "FV-2026-042",
      name: "Studio Lípa",
      total: money("7400"),
      date: date("2026-12-14"),
    },
  ],
  imported: sampleDoc(),
  existing: sampleDoc({ id: docId("42"), dueOn: date("2026-12-22") }),
  differences: ["dueOn"],
  payments: [
    {
      key: "payment:pay-1",
      payment: { id: null, amount: money("5000"), paidOn: date("2026-12-04"), note: null },
      effect: "already_recorded",
    },
    {
      key: "payment:pay-2",
      payment: { id: null, amount: money("7400"), paidOn: date("2026-12-14"), note: null },
      effect: "add",
    },
  ],
  outstandingAfter: money("0"),
  canEditNumber: true,
  ...overrides,
});

const samplePossibleDuplicate = (
  overrides?: Partial<PossibleDuplicateIssue>,
): PossibleDuplicateIssue => ({
  ...sampleNumberTaken(),
  _tag: "PossibleDuplicate",
  existing: sampleDoc({ id: docId("19"), number: "FV-2026-019" }),
  differences: ["number"],
  payments: [
    {
      key: "payment:pay-1",
      payment: { id: null, amount: money("5000"), paidOn: date("2026-12-04"), note: null },
      effect: "already_recorded",
    },
    {
      key: "payment:pay-2",
      payment: { id: null, amount: money("7400"), paidOn: date("2026-12-14"), note: null },
      effect: "review",
    },
  ],
  outstandingAfter: money("7400"),
  ...overrides,
});

const sampleSavedNumber = (overrides?: Partial<SavedNumberIssue>): SavedNumberIssue => ({
  _tag: "SavedWithDifferentNumber",
  item: {
    key: "document:inv-58",
    kind: "document",
    number: "FV-2026-058",
    name: "Studio Lípa",
    total: money("12400"),
    date: date("2026-12-01"),
  },
  dependents: [
    {
      key: "payment:p1",
      kind: "payment",
      number: "FV-2026-058",
      name: "Studio Lípa",
      total: money("5000"),
      date: date("2026-12-04"),
    },
    {
      key: "payment:p2",
      kind: "payment",
      number: "FV-2026-058",
      name: "Studio Lípa",
      total: money("7400"),
      date: date("2026-12-14"),
    },
  ],
  saved: sampleDoc({ id: docId("58"), number: "FV-2026-058" }),
  holder: sampleDoc({
    id: docId("1042"),
    number: "FV-2026-042",
    customer: "Jan Novák",
    total: money("8000"),
    issuedOn: date("2026-11-12"),
  }),
  sourceNumber: "FV-2026-042",
  possibleDuplicate: false,
  canEditNumber: true,
  ...overrides,
});

const sampleAmbiguousPayment = (
  overrides?: Partial<AmbiguousPaymentIssue>,
): AmbiguousPaymentIssue => ({
  _tag: "AmbiguousPayment",
  item: {
    key: "payment:pay-amb-1",
    kind: "payment",
    number: "FV-2026-019",
    name: "Studio Lípa",
    total: money("5000"),
    date: date("2026-12-04"),
  },
  dependents: [],
  document: {
    id: docId("19"),
    number: "FV-2026-019",
    customer: "Studio Lípa",
    total: money("12400"),
    outstanding: money("7400"),
  },
  imported: { id: null, amount: money("5000"), paidOn: date("2026-12-04"), note: "Deposit" },
  existing: {
    id: payId("1"),
    amount: money("5000"),
    paidOn: date("2026-12-05"),
    note: "Deposit",
  },
  outstandingIfSeparate: money("2400"),
  overpaysBy: null,
  ...overrides,
});

const sampleInvalidDate = (overrides?: Partial<InvalidFieldIssue>): InvalidFieldIssue => ({
  _tag: "InvalidField",
  item: {
    key: "document:inv-51",
    kind: "document",
    number: "FV-2026-051",
    name: "Jan Novák",
    total: money("8000"),
    date: date("2026-11-12"),
  },
  dependents: [],
  field: "dueOn",
  sourceValue: "2026-11-31",
  reason: "import.invalid_date",
  sameProblem: [
    {
      key: "document:inv-52",
      kind: "document",
      number: "FV-2026-052",
      name: "Studio Lípa",
      total: money("3200"),
      date: date("2026-11-14"),
    },
    {
      key: "document:inv-53",
      kind: "document",
      number: "FV-2026-053",
      name: "Eva Malá",
      total: money("6500"),
      date: date("2026-11-16"),
    },
  ],
  ...overrides,
});

const sampleUnsupported = (overrides?: Partial<UnsupportedIssue>): UnsupportedIssue => ({
  _tag: "Unsupported",
  item: {
    key: "document:inv-99",
    kind: "document",
    number: "FV-2026-099",
    name: "ACME s.r.o.",
    total: money("4200"),
    date: date("2026-12-02"),
  },
  dependents: [
    {
      key: "payment:pay-99",
      kind: "payment",
      number: "FV-2026-099",
      name: "ACME s.r.o.",
      total: money("4200"),
      date: date("2026-12-05"),
    },
  ],
  reason: "document.unsupported_type",
  fileId: "file-inv",
  ...overrides,
});

const sampleUnreadableFile = (overrides?: Partial<UnreadableFileIssue>): UnreadableFileIssue => ({
  _tag: "UnreadableFile",
  fileId: "file-inv",
  fileName: "invoices.xml",
  reason: "incomplete",
  contents: "invoices",
  ...overrides,
});

const sampleSession = (overrides?: Partial<ImportSessionView>): ImportSessionView => ({
  id: "sess-1",
  provider: "fakturoid",
  state: "review",
  revision: 3,
  startedAt: "2026-12-20T13:30:00.000Z",
  lastActiveAt: "2026-12-20T13:32:00.000Z",
  openUntil: "2027-01-19T13:32:00.000Z",
  closedAt: null,
  total: 60,
  settled: 56,
  issues: 2,
  counts: {
    contact: { ...zeroKindCounts, total: 18, added: 18 },
    document: { ...zeroKindCounts, total: 20, added: 18, held: 2 },
    expense: { ...zeroKindCounts, total: 9, added: 9 },
    payment: { ...zeroKindCounts, total: 13, added: 11, held: 2 },
  },
  open: [sampleNumberTaken(), sampleInvalidDate()],
  checking: null,
  files: [
    {
      id: "file-inv",
      name: "invoices.xml",
      status: "needs_replacement",
      contents: "invoices",
      items: 0,
    },
    { id: "file-con", name: "contacts.xml", status: "ok", contents: "contacts", items: 18 },
    { id: "file-exp", name: "expenses.xml", status: "ok", contents: "expenses", items: 9 },
  ],
  notAdded: [],
  reference: "imp-ref-8842",
  ...overrides,
});

const sampleSummary = (
  overrides?: Partial<typeof ImportSessionSummary.Type>,
): typeof ImportSessionSummary.Type => ({
  id: "sess-1",
  provider: "fakturoid",
  state: "review",
  revision: 3,
  startedAt: "2026-12-20T13:30:00.000Z",
  lastActiveAt: "2026-12-20T13:32:00.000Z",
  openUntil: "2027-01-19T13:32:00.000Z",
  closedAt: null,
  total: 60,
  settled: 56,
  issues: 2,
  ...overrides,
});

// --- 1. Locale key parity, plural slots, and copy invariants -----------------------------------

type CatalogNode = string | { readonly [key: string]: CatalogNode };

const compareText = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

const isPluralRecord = (value: { readonly [key: string]: CatalogNode }): boolean => {
  const keys = Rec.keys(value);
  return (
    keys.length > 0 &&
    Arr.every(keys, (k) => k === "one" || k === "few" || k === "many" || k === "other")
  );
};

const collectLeaves = (
  node: { readonly [key: string]: CatalogNode },
  prefix = "",
): ReadonlyArray<{
  readonly path: string;
  readonly value: string;
  readonly pluralSlots: ReadonlyArray<string> | null;
}> => {
  const out: Array<{
    readonly path: string;
    readonly value: string;
    readonly pluralSlots: ReadonlyArray<string> | null;
  }> = [];
  for (const [key, val] of Rec.toEntries(node)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (Predicate.isString(val)) {
      out.push({ path, value: val, pluralSlots: null });
    } else if (isPluralRecord(val)) {
      const slots = Rec.keys(val).sort(compareText);
      for (const [slot, text] of Rec.toEntries(val)) {
        if (Predicate.isString(text)) {
          out.push({ path: `${path}.${slot}`, value: text, pluralSlots: slots });
        }
      }
    } else {
      out.push(...collectLeaves(val, path));
    }
  }
  return out;
};

const collectNonPluralPaths = (
  node: { readonly [key: string]: CatalogNode },
  prefix = "",
): ReadonlyArray<string> => {
  const out: Array<string> = [];
  for (const [key, val] of Rec.toEntries(node)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (Predicate.isString(val)) {
      out.push(`string:${path}`);
    } else if (isPluralRecord(val)) {
      out.push(`plural:${path}`);
    } else {
      out.push(...collectNonPluralPaths(val, path));
    }
  }
  return out.sort(compareText);
};

const FORBIDDEN_FILE_DELETION_PHRASES = [
  /files? (?:are|will be|were) deleted/i,
  /delete(?:d|s)? your files/i,
  /soubor[yů]? (?:jsou|budou|byly) smazán/i,
  /súbor[yov]? (?:sú|budú|boli) vymazan/i,
  /plik[iów]? (?:zostaną|są|zostały) usunięt/i,
  /файл[иів]? (?:буде|були) видален/i,
  /tệp.*(?:sẽ bị|đã bị) xóa/i,
];

describe("locale parity and copy invariants", () => {
  test("all six locales have identical key structure, valid CLDR plural slots, non-empty strings, and never claim files are deleted", () => {
    const enPaths = collectNonPluralPaths(importSessionCatalogs.en);
    const headers = new Set<string>();

    for (const locale of LOCALES) {
      const catalog = importSessionCopy(locale);
      expect(collectNonPluralPaths(catalog)).toEqual(enPaths);
      headers.add(catalog.openImportsHeading);

      const expectedSlots = [...PLURAL_SLOTS[locale]].sort(compareText);
      const leaves = collectLeaves(catalog);
      expect(leaves.length).toBeGreaterThan(100);

      const pluralLeaves = Arr.filter(leaves, (leaf) => leaf.pluralSlots !== null);
      expect(pluralLeaves.length).toBeGreaterThan(20);
      for (const leaf of pluralLeaves) {
        expect(leaf.pluralSlots, `${locale}:${leaf.path}`).toEqual(expectedSlots);
      }

      for (const leaf of leaves) {
        expect(Str.trim(leaf.value), `${locale}:${leaf.path}`).not.toBe("");
        for (const forbidden of FORBIDDEN_FILE_DELETION_PHRASES) {
          expect(forbidden.test(leaf.value), `${locale}:${leaf.path} matched ${forbidden}`).toBe(
            false,
          );
        }
      }
    }

    expect(headers.size).toBe(LOCALES.length);
  });

  test("Czech plural edges distinguish 1, 2–4, 5+, 21 and 22 accurately", () => {
    const issues = importSessionCopy("cs").issuesNeedReview;
    expect(selectSessionPlural({ locale: "cs", forms: issues, count: 0 })).toBe(
      "0 problémů vyžaduje kontrolu",
    );
    expect(selectSessionPlural({ locale: "cs", forms: issues, count: 1 })).toBe(
      "1 problém vyžaduje kontrolu",
    );
    expect(selectSessionPlural({ locale: "cs", forms: issues, count: 2 })).toBe(
      "2 problémy vyžadují kontrolu",
    );
    expect(selectSessionPlural({ locale: "cs", forms: issues, count: 4 })).toBe(
      "4 problémy vyžadují kontrolu",
    );
    expect(selectSessionPlural({ locale: "cs", forms: issues, count: 5 })).toBe(
      "5 problémů vyžaduje kontrolu",
    );
    // In Czech, 21 and 22 take `other` (unlike Ukrainian).
    expect(selectSessionPlural({ locale: "cs", forms: issues, count: 21 })).toBe(
      "21 problémů vyžaduje kontrolu",
    );
    expect(selectSessionPlural({ locale: "cs", forms: issues, count: 22 })).toBe(
      "22 problémů vyžaduje kontrolu",
    );
  });

  test("Ukrainian plural edges handle 1, 2–4, 5–20, 11–14, 21, 22, 25 accurately", () => {
    const issues = importSessionCopy("uk").issuesNeedReview;
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 0 })).toBe(
      "0 проблем потребують перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 1 })).toBe(
      "1 проблема потребує перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 2 })).toBe(
      "2 проблеми потребують перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 4 })).toBe(
      "4 проблеми потребують перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 5 })).toBe(
      "5 проблем потребують перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 11 })).toBe(
      "11 проблем потребують перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 12 })).toBe(
      "12 проблем потребують перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 21 })).toBe(
      "21 проблема потребує перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 22 })).toBe(
      "22 проблеми потребують перевірки",
    );
    expect(selectSessionPlural({ locale: "uk", forms: issues, count: 25 })).toBe(
      "25 проблем потребують перевірки",
    );
  });
});

// --- 2. Screen 08 & all session states ---------------------------------------------------------

describe("session list rows and every session state", () => {
  test("presentImportSessionListRow formats every state, expiry line, just-now activity, and action emphasis", () => {
    const review = presentImportSessionListRow({
      summary: sampleSummary(),
      locale: "en",
      now: "2026-12-21T12:00:00.000Z",
    });
    expect(review.title).toBe("Fakturoid · 2 issues need review");
    expect(review.progressText).toBe("56 of 60 items complete");
    expect(review.metaLine).toBe("Last active 20 Dec 2026 · Open until 19 Jan 2027");
    expect(review.actionLabel).toBe("Review issues");
    expect(review.actionEmphasis).toBe("primary");
    expect(review.actionable).toBe(true);
    expect(review.providerMonogram).toBe("FA");

    const runningJustNow = presentImportSessionListRow({
      summary: sampleSummary({
        provider: "idoklad",
        state: "running",
        total: 85,
        settled: 31,
        issues: 0,
        openUntil: null,
        lastActiveAt: "2026-12-20T13:32:00.000Z",
      }),
      locale: "en",
      now: "2026-12-20T13:32:45.000Z",
    });
    expect(runningJustNow.title).toBe("iDoklad · Importing");
    expect(runningJustNow.progressText).toBe("31 of 85 items complete");
    expect(runningJustNow.metaLine).toBe("Last active just now");
    expect(runningJustNow.actionLabel).toBe("View progress");
    expect(runningJustNow.actionEmphasis).toBe("secondary");
    expect(runningJustNow.actionable).toBe(false);

    const states: ReadonlyArray<ImportSessionStateValue> = [
      "running",
      "checking",
      "review",
      "paused",
      "abandoning",
      "completed",
      "abandoned",
      "expired",
    ];
    for (const state of states) {
      const closedAt = isImportSessionClosed(state) ? "2027-01-19T13:32:00.000Z" : null;
      const row = presentImportSessionListRow({
        summary: sampleSummary({
          state,
          closedAt,
          openUntil: closedAt === null ? "2027-01-19T13:32:00.000Z" : null,
        }),
        locale: "cs",
      });
      expect(row.title).toContain("Fakturoid · ");
      expect(row.actionLabel).not.toBe("");
    }
  });

  test("presentImportSessionScreen dispatches all 8 states to the matching screen variant", () => {
    const active: ReadonlyArray<ImportSessionStateValue> = [
      "running",
      "checking",
      "paused",
      "abandoning",
    ];
    for (const state of active) {
      const screen = presentImportSessionScreen({
        session: sampleSession({ state }),
        locale: "en",
      });
      expect(screen._tag).toBe("Progress");
    }
    expect(
      presentImportSessionScreen({ session: sampleSession({ state: "review" }), locale: "en" })
        ._tag,
    ).toBe("Overview");
    expect(
      presentImportSessionScreen({
        session: sampleSession({ state: "completed", open: [], issues: 0 }),
        locale: "en",
      })._tag,
    ).toBe("Summary");
    expect(
      presentImportSessionScreen({
        session: sampleSession({ state: "abandoned", closedAt: "2026-12-21T10:00:00.000Z" }),
        locale: "en",
      })._tag,
    ).toBe("Closed");
    expect(
      presentImportSessionScreen({
        session: sampleSession({ state: "expired", closedAt: "2027-01-19T10:00:00.000Z" }),
        locale: "en",
      })._tag,
    ).toBe("Closed");
  });

  test("progress screens cover checking offline (07), checking one online (07-check), resumed (07c), paused, and abandoning", () => {
    const checkingItem = {
      key: "payment:p-7400",
      kind: "payment" as const,
      number: "FV-2026-019",
      name: "Studio Lípa",
      total: money("7400"),
      date: date("2026-12-14"),
    };

    const offline07 = presentImportSessionProgress({
      session: sampleSession({
        state: "checking",
        total: 60,
        settled: 48,
        checking: { item: checkingItem, document: null, checkedAt: "2026-12-20T13:32:00.000Z" },
      }),
      locale: "en",
      online: false,
    });
    expect(offline07.heading).toBe("Checking what was saved");
    expect(offline07.summary).toBe("The connection dropped during your Fakturoid import.");
    expect(offline07.progressCard?.percent).toBe(80);
    expect(offline07.progressCard?.caption).toBe(
      `48 of 60 items complete · ${formatTime({ locale: "en", instant: "2026-12-20T13:32:00.000Z" })}`,
    );
    expect(offline07.asideHeading).toBe("No action needed");
    expect(offline07.asideNote).toBe("You can close this screen. The import will stay open.");

    const online07Check = presentImportSessionProgress({
      session: sampleSession({
        state: "checking",
        total: 60,
        settled: 59,
        checking: {
          item: checkingItem,
          document: DocumentId.make("0198f000-0000-7000-8000-000000000019"),
          checkedAt: "2026-12-20T13:36:00.000Z",
        },
      }),
      locale: "en",
      online: true,
    });
    expect(online07Check.heading).toBe("Checking one payment");
    expect(online07Check.summary).toBe("59 of 60 items complete · Fakturoid");
    expect(online07Check.progressCard).toBeNull();
    expect(offline07.itemCard?.link).toBeNull();
    expect(online07Check.itemCard?.link).toEqual({
      label: "View invoice payments",
      target: { kind: "document_payments", id: "0198f000-0000-7000-8000-000000000019" },
    });
    expect(online07Check.checkStatusCard?.heading).toBe(
      `Last checked at ${formatTime({ locale: "en", instant: "2026-12-20T13:36:00.000Z" })}`,
    );
    expect(online07Check.details.reference).toBe("imp-ref-8842");

    const resumed07c = presentImportSessionProgress({
      session: sampleSession({ state: "running", total: 60, settled: 54 }),
      locale: "en",
      resumedItem: checkingItem,
    });
    expect(resumed07c.state).toBe("resumed");
    expect(resumed07c.heading).toBe("Import resumed");
    expect(resumed07c.summary).toBe(
      "We confirmed the payment was saved. You don’t need to import it again.",
    );
    expect(resumed07c.progressCard?.caption).toBe("Importing the remaining 6 items…");

    const paused = presentImportSessionProgress({
      session: sampleSession({ state: "paused" }),
      locale: "en",
    });
    expect(paused.showSpinner).toBe(false);
    expect(paused.heading).toBe("Import paused");
    expect(paused.asideBody).toContain("permissions changed");

    const abandoning = presentImportSessionProgress({
      session: sampleSession({ state: "abandoning" }),
      locale: "en",
    });
    expect(abandoning.showSpinner).toBe(true);
    expect(abandoning.heading).toBe("Closing this import");
    expect(abandoning.details.canAbandon).toBe(false);
  });
});

// --- 3. Screen 01 overview & every issue tag ---------------------------------------------------

describe("issue list overview and every issue tag", () => {
  test("screen 01 groups dependents, highlights first primary action, includes expiry line and support reference under details", () => {
    const overview = presentImportSessionOverview({
      session: sampleSession(),
      locale: "en",
    });
    expect(overview.heading).toBe("2 issues need review");
    expect(overview.metaLine).toBe("Fakturoid · 20 Dec 2026");
    expect(overview.summaryLine).toBe(
      "56 of 60 items complete · 2 invoices and 2 payments on hold",
    );
    expect(overview.expiryLine).toBe("Resume on any device until 19 Jan 2027.");
    expect(overview.issues).toHaveLength(2);
    expect(overview.issues[0]?.title).toBe("Invoice number already in use");
    expect(overview.issues[0]?.detail).toBe("2 payments are waiting for your decision.");
    expect(overview.issues[0]?.actionLabel).toBe("Compare invoices");
    expect(overview.issues[0]?.actionEmphasis).toBe("primary");
    expect(overview.issues[1]?.title).toBe("Invalid due date");
    expect(overview.issues[1]?.detail).toBe("31 November 2026 isn’t a valid date.");
    expect(overview.issues[1]?.actionLabel).toBe("Fix date");
    expect(overview.issues[1]?.actionEmphasis).toBe("secondary");
    expect(overview.details.toggleLabel).toBe("Import details and options");
    expect(overview.details.reference).toBe("imp-ref-8842");
    expect(overview.details.canAbandon).toBe(true);
  });

  test("overview renders rows for all 7 issue tags cleanly", () => {
    const allSeven: ReadonlyArray<ImportIssue> = [
      sampleNumberTaken(),
      samplePossibleDuplicate(),
      sampleSavedNumber(),
      sampleAmbiguousPayment(),
      sampleInvalidDate(),
      sampleUnsupported(),
      sampleUnreadableFile(),
    ];
    const overview = presentImportSessionOverview({
      session: sampleSession({ open: allSeven, issues: allSeven.length }),
      locale: "en",
    });
    expect(Arr.map(overview.issues, (row) => row.tag)).toEqual([
      "NumberTaken",
      "PossibleDuplicate",
      "SavedWithDifferentNumber",
      "AmbiguousPayment",
      "InvalidField",
      "Unsupported",
      "UnreadableFile",
    ]);
    expect(overview.issues[6]?.id).toBe("file:file-inv");
    expect(overview.issues[6]?.actionLabel).toBe("Replace file");
  });

  test("screens 02 and 02b: invoice comparison highlights diffs, payment effects, outcome sentence, and builds UseExisting / ImportSeparately", () => {
    const numTaken = sampleNumberTaken();
    const vm02 = presentInvoiceComparison({ issue: numTaken, provider: "fakturoid", locale: "en" });
    expect(vm02.heading).toBe("Is this the same invoice?");
    expect(vm02.subtitle).toBe("The number is already in use. The due dates differ.");
    expect(
      Arr.map(
        Arr.filter(vm02.rows, (r) => r.isDifferent),
        (r) => r.field,
      ),
    ).toEqual(["dueOn"]);
    expect(Arr.map(vm02.payments, (p) => p.effectLabel)).toEqual([
      "Already recorded",
      "Will be added",
    ]);
    expect(vm02.outcomeText).toContain("Kvitbit will keep the existing invoice and its due date.");
    expect(vm02.outcomeText).toContain("will mark it paid.");
    expect(vm02.confirmLabel).toBe("Use existing invoice and add payment");
    expect(vm02.canCorrectNumber).toBe(true);
    expect(vm02.canImportSeparately).toBe(false);
    expect(vm02.skipLabel).toBe("Skip invoice and payments");

    const useExistingRes = buildUseExistingResolution(numTaken);
    expect(useExistingRes).toEqual({
      _tag: "UseExisting",
      key: "document:inv-42",
      document: docId("42"),
      payments: [
        { key: "payment:pay-1", effect: "already_recorded" },
        { key: "payment:pay-2", effect: "add" },
      ],
    });

    const dup = samplePossibleDuplicate();
    const vm02b = presentInvoiceComparison({ issue: dup, provider: "fakturoid", locale: "en" });
    expect(vm02b.subtitle).toBe(
      "The customer, currency, total and issue date match. The numbers differ.",
    );
    expect(
      Arr.map(
        Arr.filter(vm02b.rows, (r) => r.isDifferent),
        (r) => r.field,
      ),
    ).toEqual(["number"]);
    expect(vm02b.confirmLabel).toBe("Use existing invoice");
    expect(vm02b.outcomeText).toContain("Kvitbit will keep the existing invoice.");
    expect(vm02b.outcomeText).toContain("review the");
    expect(vm02b.canImportSeparately).toBe(true);
    expect(vm02b.importSeparatelyLabel).toBe("Import as separate invoice");
    expect(buildImportSeparatelyResolution(dup)).toEqual({
      _tag: "ImportSeparately",
      key: "document:inv-42",
    });
  });

  test("invoice comparison handles multi-currency invoices and mixed-currency payments without throwing", () => {
    const multiCurrency = sampleNumberTaken({
      imported: sampleDoc({ total: money("500", "EUR"), vat: money("86.78", "EUR") }),
      existing: sampleDoc({
        id: docId("100"),
        total: money("12500", "CZK"),
        vat: money("2169.42", "CZK"),
      }),
      differences: ["currency", "total"],
      payments: [
        {
          key: "payment:p-eur",
          payment: {
            id: null,
            amount: money("200", "EUR"),
            paidOn: date("2026-12-04"),
            note: null,
          },
          effect: "add",
        },
        {
          key: "payment:p-jpy",
          payment: {
            id: null,
            amount: money("15000", "JPY"),
            paidOn: date("2026-12-05"),
            note: null,
          },
          effect: "add",
        },
      ],
      outstandingAfter: money("5000", "CZK"),
    });

    const vm = presentInvoiceComparison({
      issue: multiCurrency,
      provider: "fakturoid",
      locale: "en",
    });
    const totalRow = Arr.findFirst(vm.rows, (r) => r.field === "total");
    expect(totalRow._tag === "Some" && totalRow.value.isDifferent).toBe(true);
    expect(totalRow._tag === "Some" && totalRow.value.importedValue).toContain("€");
    expect(totalRow._tag === "Some" && totalRow.value.existingValue).toContain("CZK");
    expect(vm.payments[1]?.amount.text).not.toContain(".00");
    expect(vm.outcomeText).toContain("Adding 2 payments will leave");
    expect(vm.confirmLabel).toBe("Use existing invoice and add 2 payments");
  });

  test("screens 03, 03b, 03c: saved number keep/change, live check, and possible duplicate review", () => {
    const saved = sampleSavedNumber();
    const vm03 = presentSavedNumberIssue({ issue: saved, provider: "fakturoid", locale: "en" });
    expect(vm03.mode).toBe("choose");
    expect(vm03.heading).toBe("Invoice saved with a different number");
    expect(vm03.choice.keepLabel).toBe("Keep FV-2026-058");
    expect(vm03.dependentsNextHint).toBe("Next, review 2 linked payments.");
    expect(buildKeepSavedNumberResolution(saved)).toEqual({
      _tag: "KeepSavedNumber",
      key: "document:inv-58",
    });

    const vm03b = presentSavedNumberIssue({
      issue: saved,
      provider: "fakturoid",
      locale: "en",
      editing: true,
      draftNumber: "FV-2026-043",
      checkResult: { key: "document:inv-58", problem: null },
    });
    expect(vm03b.mode).toBe("edit");
    expect(vm03b.edit.statusText).toBe("Available");
    expect(vm03b.edit.statusTone).toBe("positive");
    expect(vm03b.edit.canSave).toBe(true);
    expect(vm03b.edit.reservedNote).toBe("The old number FV-2026-058 will stay reserved.");
    expect(buildChangeSavedNumberResolution({ issue: saved, number: "  FV-2026-043  " })).toEqual({
      _tag: "ChangeSavedNumber",
      key: "document:inv-58",
      number: "FV-2026-043",
    });
    expect(buildChangeSavedNumberResolution({ issue: saved, number: "   " })).toBeNull();

    const takenEdit = presentSavedNumberIssue({
      issue: saved,
      provider: "fakturoid",
      locale: "en",
      editing: true,
      draftNumber: "FV-2026-042",
    });
    expect(takenEdit.edit.canSave).toBe(false);
    expect(takenEdit.edit.statusTone).toBe("error");

    const dupSaved = sampleSavedNumber({ possibleDuplicate: true });
    const vm03c = presentSavedNumberIssue({ issue: dupSaved, provider: "fakturoid", locale: "en" });
    expect(vm03c.mode).toBe("possible_duplicate");
    expect(vm03c.possibleDuplicate?.heading).toBe("These may be the same invoice");
    expect(vm03c.possibleDuplicate?.note).toContain("won’t merge or delete either one");
  });

  test("screens 04, 04b, 04c & 07-match: ambiguous payment never preselects, shows balances, and requires explicit overpayment confirmation", () => {
    expect(INITIAL_AMBIGUOUS_PAYMENT_CHOICE).toBeNull();

    const issue = sampleAmbiguousPayment();
    const vm04 = presentAmbiguousPayment({ issue, provider: "fakturoid", locale: "en" });
    expect(vm04.selectedChoice).toBeNull();
    expect(vm04.confirmDisabled).toBe(true);
    expect(vm04.confirmLabel).toBe("Confirm choice");
    expect(vm04.subtitle).toBe("The amounts match, but the dates differ by a day.");
    expect(Arr.every(vm04.choices, (c) => !c.selected)).toBe(true);
    expect(buildAmbiguousPaymentResolution({ issue, choice: null })).toBeNull();
    expect(vm04.focusSummary.heading).toBe("One payment needs review");
    expect(vm04.focusSummary.matchBody).toContain("one day later.");

    const vm04b = presentAmbiguousPayment({
      issue,
      provider: "fakturoid",
      locale: "en",
      selectedChoice: "same",
    });
    expect(vm04b.confirmDisabled).toBe(false);
    expect(vm04b.confirmLabel).toBe("Confirm same payment");
    expect(buildAmbiguousPaymentResolution({ issue, choice: "same" })).toEqual({
      _tag: "SamePayment",
      key: "payment:pay-amb-1",
      payment: payId("1"),
    });

    const overpayIssue = sampleAmbiguousPayment({
      document: {
        id: docId("19"),
        number: "FV-2026-019",
        customer: "Studio Lípa",
        total: money("12400"),
        outstanding: money("0"),
      },
      imported: { id: null, amount: money("7400"), paidOn: date("2026-12-14"), note: "Balance" },
      existing: {
        id: payId("2"),
        amount: money("7400"),
        paidOn: date("2026-12-15"),
        note: "Balance",
      },
      outstandingIfSeparate: money("-7400"),
      overpaysBy: money("7400"),
    });

    const vm04c = presentAmbiguousPayment({
      issue: overpayIssue,
      provider: "fakturoid",
      locale: "en",
      selectedChoice: "separate",
    });
    expect(vm04c.balanceLine).toContain("Paid in full");
    expect(vm04c.overpaymentWarning).toContain("This will overpay the invoice by");
    expect(vm04c.confirmLabel).toBe("Record overpayment");
    expect(buildAmbiguousPaymentResolution({ issue: overpayIssue, choice: "separate" })).toEqual({
      _tag: "SeparatePayment",
      key: "payment:pay-amb-1",
      overpaysBy: money("7400"),
    });

    const overpayOnly = sampleAmbiguousPayment({
      existing: null,
      overpaysBy: money("1000"),
      outstandingIfSeparate: money("-1000"),
    });
    const vmOverpayOnly = presentAmbiguousPayment({
      issue: overpayOnly,
      provider: "fakturoid",
      locale: "en",
    });
    expect(vmOverpayOnly.heading).toBe("This payment exceeds the balance");
    expect(Arr.map(vmOverpayOnly.choices, (c) => c.value)).toEqual(["separate", "skip"]);
    expect(buildAmbiguousPaymentResolution({ issue: overpayOnly, choice: "same" })).toBeNull();
    expect(buildAmbiguousPaymentResolution({ issue: overpayOnly, choice: "skip" })).toEqual({
      _tag: "Skip",
      key: "payment:pay-amb-1",
    });
  });

  test("screens 05, 05b, 05c: impossible date explanation, inline validation, and bulk selection preview", () => {
    const issue = sampleInvalidDate();

    const vm05En = presentInvalidFieldFix({
      issue,
      provider: "fakturoid",
      locale: "en",
      value: "30 Nov 2026",
    });
    expect(vm05En.heading).toBe("Fix due date");
    expect(vm05En.reasonText).toBe("Fakturoid lists 31 November 2026. November has 30 days.");
    expect(vm05En.canSubmit).toBe(true);
    expect(vm05En.normalizedValue).toBe("2026-11-30");
    expect(vm05En.hintText).toBe("Only this invoice will use the new date.");
    expect(vm05En.submitLabel).toBe("Import this invoice");
    expect(vm05En.bulkOffer?.text).toBe("2 other invoices have the same invalid date.");
    expect(vm05En.bulkOffer?.disabled).toBe(false);

    const vm05Cs = presentInvalidFieldFix({
      issue,
      provider: "fakturoid",
      locale: "cs",
      value: "30. 11. 2026",
    });
    expect(vm05Cs.reasonText).toBe("Fakturoid uvádí 31. listopadu 2026. Listopad má 30 dní.");
    expect(vm05Cs.normalizedValue).toBe("2026-11-30");

    const vm05c = presentInvalidFieldFix({
      issue,
      provider: "fakturoid",
      locale: "en",
      value: "31 Nov 2026",
    });
    expect(vm05c.canSubmit).toBe(false);
    expect(vm05c.errorText).toBe("Enter a day from 1 to 30 for November.");
    expect(vm05c.bulkOffer?.disabled).toBe(true);

    // Leap year edge cases
    expect(daysInMonth({ year: 2024, month: 2 })).toBe(29);
    expect(daysInMonth({ year: 2026, month: 2 })).toBe(28);
    expect(
      validateImportFieldValue({ field: "dueOn", value: "2024-02-29", locale: "en" }).valid,
    ).toBe(true);
    expect(
      validateImportFieldValue({ field: "dueOn", value: "2026-02-29", locale: "en" }).error,
    ).toBe("Enter a day from 1 to 28 for February.");

    // Bulk selection state helpers + screen 05b
    const allSelected = initBulkSelection(issue);
    expect(allSelected).toEqual(["document:inv-51", "document:inv-52", "document:inv-53"]);
    const twoSelected = toggleBulkSelection({ selected: allSelected, key: "document:inv-53" });
    expect(isBulkKeySelected({ selected: twoSelected, key: "document:inv-53" })).toBe(false);
    expect(isBulkKeySelected({ selected: twoSelected, key: "document:inv-51" })).toBe(true);

    const vm05b = presentBulkFieldPreview({
      issue,
      locale: "en",
      newValue: "2026-11-30",
      selectedKeys: twoSelected,
    });
    expect(vm05b.heading).toBe("Preview due date changes");
    expect(vm05b.asideHeading).toBe("Due date for 2 selected invoices");
    expect(vm05b.beforeValue).toBe("31 Nov 2026");
    expect(vm05b.afterValue).toBe("30 Nov 2026");
    expect(vm05b.summaryText).toBe(
      "Both invoices are ready to import. The unselected invoice will stay in review.",
    );
    expect(vm05b.submitLabel).toBe("Import 2 invoices");
    expect(vm05b.canSubmit).toBe(true);

    expect(
      buildBulkEditResolutions({ keys: twoSelected, field: "dueOn", value: "2026-11-30" }),
    ).toEqual([
      buildEditFieldResolution({ key: "document:inv-51", field: "dueOn", value: "2026-11-30" }),
      buildEditFieldResolution({ key: "document:inv-52", field: "dueOn", value: "2026-11-30" }),
    ]);

    const noneSelected = setAllBulkSelection({ issue, selectAll: false });
    const vm05bNone = presentBulkFieldPreview({
      issue,
      locale: "en",
      newValue: "2026-11-30",
      selectedKeys: noneSelected,
    });
    expect(vm05bNone.canSubmit).toBe(false);
    expect(vm05bNone.asideHeading).toBe("No items selected");

    const vm05bProblem = presentBulkFieldPreview({
      issue,
      locale: "en",
      newValue: "2026-11-30",
      selectedKeys: twoSelected,
      checkResults: [
        {
          key: "document:inv-52",
          problem: { field: "dueOn", reason: "document.due_before_issue" },
        },
      ],
    });
    expect(vm05bProblem.canSubmit).toBe(false);
    expect(vm05bProblem.rows[1]?.problemText).toBe("The due date can’t be before the issue date.");
  });

  test("inline validation covers numbers, amounts, totals, IČO, DIČ, and names", () => {
    expect(validateImportFieldValue({ field: "amount", value: "1 234,50", locale: "cs" })).toEqual({
      valid: true,
      normalized: "1234.50",
      error: null,
    });
    expect(validateImportFieldValue({ field: "amount", value: "0", locale: "en" }).valid).toBe(
      false,
    );
    expect(validateImportFieldValue({ field: "total", value: "0", locale: "en" }).valid).toBe(true);
    expect(validateImportFieldValue({ field: "ico", value: "27082440", locale: "cs" })).toEqual({
      valid: true,
      normalized: "27082440",
      error: null,
    });
    expect(validateImportFieldValue({ field: "ico", value: "27082441", locale: "cs" }).valid).toBe(
      false,
    );
    expect(validateImportFieldValue({ field: "dic", value: "cz27082440", locale: "cs" })).toEqual({
      valid: true,
      normalized: "CZ27082440",
      error: null,
    });
    expect(validateImportFieldValue({ field: "name", value: "  ", locale: "en" }).valid).toBe(
      false,
    );
  });

  test("an exchange-rate outage reads as temporary and never blames the file", () => {
    const issue = { ...sampleUnsupported(), reason: "import.rates_unavailable" };
    const view = presentUnsupportedIssue({ issue, locale: "en" });
    expect(issue.fileId).not.toBeNull();
    expect(view).toMatchObject({
      heading: "Exchange rate unavailable",
      body: "This is usually temporary. Leave this item for now and open it again later, or skip it.",
      canReplaceFile: false,
    });
    for (const locale of LOCALES) {
      const other = presentUnsupportedIssue({ issue: sampleUnsupported(), locale });
      const outage = presentUnsupportedIssue({ issue, locale });
      expect(outage.heading).not.toBe(other.heading);
      expect(outage.body).not.toBe(other.body);
    }
    const overview = presentImportSessionOverview({
      session: sampleSession({ open: [issue], issues: 1 }),
      locale: "en",
    });
    expect(overview.issues[0]?.title).toBe("Exchange rate unavailable");
  });

  test("unsupported item and file replacement screens (06, 06b, 06c)", () => {
    const unsupported = presentUnsupportedIssue({ issue: sampleUnsupported(), locale: "en" });
    expect(unsupported.heading).toBe("Item can’t be imported");
    expect(unsupported.reasonText).toBe("This document type isn’t supported.");
    expect(unsupported.skipLabel).toBe("Skip item and linked items");
    expect(unsupported.canReplaceFile).toBe(true);
    expect(buildSkipResolution("document:inv-99")).toEqual({
      _tag: "Skip",
      key: "document:inv-99",
    });

    const unreadable = sampleUnreadableFile();
    const session = sampleSession();

    const vm06 = presentFileReplacement({ issue: unreadable, session, locale: "en" });
    expect(vm06.mode).toBe("pick");
    expect(vm06.heading).toBe("Replace the invoice file");
    expect(vm06.subtitle).toBe(
      "The XML ends in the middle of an invoice. Export the file again to include the missing data.",
    );
    expect(vm06.files[0]?.isError).toBe(true);
    expect(vm06.files[1]?.statusText).toBe("Imported · 18 contacts");

    const previewOk: typeof ImportReplacePreview.Type = {
      problem: null,
      ready: [
        {
          key: "document:inv-1",
          kind: "document",
          number: "FV-1",
          name: "A",
          total: money("100"),
          date: date("2026-12-01"),
        },
        {
          key: "payment:pay-1",
          kind: "payment",
          number: "FV-1",
          name: "A",
          total: money("100"),
          date: date("2026-12-02"),
        },
      ],
      alreadyImported: [
        {
          key: "document:inv-0",
          kind: "document",
          number: "FV-0",
          name: "A",
          total: money("50"),
          date: date("2026-11-30"),
        },
      ],
      onHold: [
        {
          key: "document:inv-2",
          kind: "document",
          number: "FV-2",
          name: "B",
          total: money("200"),
          date: date("2026-12-03"),
        },
      ],
      skipped: [],
    };

    const vm06b = presentFileReplacement({
      issue: unreadable,
      session,
      locale: "en",
      selectedFileName: "invoices-dec.xml",
      preview: previewOk,
    });
    expect(vm06b.mode).toBe("preview");
    expect(vm06b.heading).toBe("Review replacement file");
    expect(vm06b.subtitle).toBe("invoices-dec.xml will replace invoices.xml");
    expect(vm06b.preview?.groups[0]?.title).toBe("2 ready to import");
    expect(vm06b.preview?.groups[0]?.description).toBe("1 invoice and 1 payment");
    expect(vm06b.preview?.groups[1]?.description).toBe("These invoices will stay unchanged.");
    expect(vm06b.preview?.confirmLabel).toBe("Import 2 items");

    const vm06c = presentFileReplacement({
      issue: unreadable,
      session,
      locale: "en",
      selectedFileName: "contacts-dec.xml",
      preview: {
        problem: { reason: "wrong_contents", contents: "contacts" },
        ready: [],
        alreadyImported: [],
        onHold: [],
        skipped: [],
      },
    });
    expect(vm06c.mode).toBe("wrong_file");
    expect(vm06c.wrongFile?.errorText).toBe("This is a contact export. Choose an invoice file.");
    expect(vm06c.hintText).toBe("Nothing changed. Your original files are still available.");

    const withSkipped = presentFileReplacement({
      issue: unreadable,
      session,
      locale: "en",
      preview: {
        ...previewOk,
        alreadyImported: [],
        onHold: [],
        skipped: previewOk.alreadyImported,
      },
    });
    expect(withSkipped.preview?.groups[1]).toMatchObject({
      kind: "skipped",
      title: "Skipped by you",
      description: "1 invoice",
    });
  });

  test("replacing a file that was read correctly makes no claim that it is broken", () => {
    const session = sampleSession();
    const readable = Arr.findFirst(session.files, ({ status }) => status === "ok");
    if (readable._tag === "None") throw new Error("The sample needs a readable file");
    const file = findReplaceableFile({ session, fileId: readable.value.id });
    expect(file).toMatchObject({ fileName: readable.value.name, reason: null });
    if (file === null) return;
    const vm = presentFileReplacement({ issue: file, session, locale: "en" });
    expect(vm.subtitle).toBe("Choose a new export to use instead of this file.");
    expect(findReplaceableFile({ session, fileId: "missing" })).toBeNull();
  });
});

// --- 4. Abandon, Closed-after-30-days, and Summary screens (08b, 08c, 09, 09b) -----------------

describe("abandon confirmation, closed after 30 days, and final summary", () => {
  test("screen 08b: abandon confirmation states what stays, what drops, and cannot resume", () => {
    const vm = presentAbandonConfirmation({ session: sampleSession(), locale: "en" });
    expect(vm.heading).toBe("Abandon this import?");
    expect(vm.staysHeading).toBe("56 items stay in Kvitbit");
    expect(vm.staysBody).toBe("Nothing already imported will be changed or deleted.");
    expect(vm.droppedHeading).toBe("4 items won’t be imported");
    expect(vm.droppedBody).toBe("2 invoices and 2 payments are still on hold.");
    expect(vm.cannotResumeHeading).toBe("You can’t resume this import");
    expect(vm.keepOpenLabel).toBe("Keep import open");
    expect(vm.confirmLabel).toBe("Abandon import");
  });

  test("screen 08c: closed after 30 days explains inactivity without mentioning deleted files", () => {
    const expired = presentClosedSession({
      session: sampleSession({
        state: "expired",
        closedAt: "2027-01-19T12:00:00.000Z",
        openUntil: null,
        open: [],
        notAdded: [
          {
            item: {
              key: "document:inv-42",
              kind: "document",
              number: "FV-2026-042",
              name: "Studio Lípa",
              total: money("12400"),
              date: date("2026-12-01"),
            },
            outcome: "not_imported",
            record: null,
          },
        ],
      }),
      locale: "en",
    });
    expect(expired.heading).toBe("This import has closed");
    expect(expired.importedHeading).toBe("56 items were imported");
    expect(expired.importedBody).toBe("They’re still in Kvitbit.");
    expect(expired.notImportedHeading).toBe("4 items weren’t imported");
    expect(expired.notImportedBody).toBe(
      "There was no activity for 30 days, so we closed the import on 19 Jan 2027.",
    );
    expect(expired.viewNotImportedLabel).toBe("View the 4 items");
    expect(expired.notImportedItems).toHaveLength(1);
  });

  test("screens 09 and 09b: final summary shows counts, not-added items with links, and details reference", () => {
    const allAdded = presentImportSummary({
      session: sampleSession({
        state: "completed",
        settled: 60,
        issues: 0,
        open: [],
        counts: {
          contact: { ...zeroKindCounts, total: 18, added: 18 },
          document: { ...zeroKindCounts, total: 20, added: 20 },
          payment: { ...zeroKindCounts, total: 13, added: 13 },
          expense: { ...zeroKindCounts, total: 9, added: 9 },
        },
        notAdded: [],
      }),
      locale: "en",
    });
    expect(allAdded.heading).toBe("Import complete");
    expect(allAdded.summaryLine).toBe("All 60 items from Fakturoid are in Kvitbit.");
    expect(allAdded.addedHeading).toBeNull();
    expect(allAdded.notAddedHeading).toBeNull();
    expect(Arr.map(allAdded.counts, (c) => [c.label, c.added])).toEqual([
      ["Contacts", 18],
      ["Invoices", 20],
      ["Payments", 13],
      ["Expenses", 9],
    ]);
    expect(allAdded.details.reference).toBe("imp-ref-8842");

    const partial = presentImportSummary({
      session: sampleSession({
        state: "completed",
        settled: 60,
        issues: 0,
        open: [],
        counts: {
          contact: { ...zeroKindCounts, total: 18, added: 18 },
          document: { ...zeroKindCounts, total: 20, added: 18, matched: 1, skipped: 1 },
          payment: { ...zeroKindCounts, total: 13, added: 12, alreadyRecorded: 1 },
          expense: { ...zeroKindCounts, total: 9, added: 9 },
        },
        notAdded: [
          {
            item: {
              key: "document:inv-42",
              kind: "document",
              number: "FV-2026-042",
              name: "Studio Lípa",
              total: money("12400"),
              date: date("2026-12-01"),
            },
            outcome: "matched",
            record: { document: docId("42") },
          },
          {
            item: {
              key: "payment:pay-19",
              kind: "payment",
              number: "FV-2026-019",
              name: "Studio Lípa",
              total: money("7400"),
              date: date("2026-12-14"),
            },
            outcome: "already_recorded",
            record: { document: docId("19") },
          },
          {
            item: {
              key: "document:inv-51",
              kind: "document",
              number: "FV-2026-051",
              name: "Jan Novák",
              total: money("8000"),
              date: date("2026-11-12"),
            },
            outcome: "skipped",
            record: null,
          },
        ],
      }),
      locale: "en",
    });
    expect(partial.summaryLine).toBe("57 of 60 items from Fakturoid were added to Kvitbit.");
    expect(partial.addedHeading).toBe("Added");
    expect(partial.notAddedHeading).toBe("Not added");
    expect(partial.notAdded[0]?.title).toBe("Matched to an existing invoice");
    expect(partial.notAdded[0]?.linkLabel).toBe("View invoice");
    expect(partial.notAdded[0]?.linkTarget).toEqual({ kind: "document", id: docId("42") });
    expect(partial.notAdded[1]?.title).toBe("Payment already recorded");
    expect(partial.notAdded[1]?.linkLabel).toBe("View invoice payments");
    expect(partial.notAdded[1]?.linkTarget).toEqual({
      kind: "document_payments",
      id: docId("19"),
    });
    expect(partial.notAdded[2]?.title).toBe("Skipped by you");
    expect(partial.notAdded[2]?.linkTarget).toBeNull();
  });
});

// --- 5. Navigation, polling policy, actionability, and error copy ------------------------------

describe("state helpers, polling policy, and error copy", () => {
  test("findImportIssue and nextImportIssue step cleanly through open issues", () => {
    const session = sampleSession();
    expect(findImportIssue({ session, issueId: "document:inv-51" })?._tag).toBe("InvalidField");
    expect(findImportIssue({ session, issueId: "missing" })).toBeNull();

    // First issue when no current id, or after resolving the previous one
    expect(importIssueId(nextImportIssue({ session }) ?? sampleInvalidDate())).toBe(
      "document:inv-42",
    );
    expect(
      importIssueId(
        nextImportIssue({ session, afterIssueId: "document:already-resolved" }) ??
          sampleInvalidDate(),
      ),
    ).toBe("document:inv-42");

    // "Decide later" advances to next open issue and wraps around
    expect(
      importIssueId(
        nextImportIssue({ session, afterIssueId: "document:inv-42" }) ?? sampleNumberTaken(),
      ),
    ).toBe("document:inv-51");
    expect(
      importIssueId(
        nextImportIssue({ session, afterIssueId: "document:inv-51" }) ?? sampleInvalidDate(),
      ),
    ).toBe("document:inv-42");

    // Single remaining issue returns null on "Decide later"
    const single = sampleSession({ open: [sampleInvalidDate()] });
    expect(nextImportIssue({ session: single, afterIssueId: "document:inv-51" })).toBeNull();
  });

  test("polling policy is fast while active, backs off while idle, and stops when closed or offline", () => {
    expect(importSessionPollPolicy({ state: "running" })).toEqual({
      shouldPoll: true,
      intervalMs: 2_000,
      mode: "fast",
    });
    expect(importSessionPollPolicy({ state: "checking" })).toEqual({
      shouldPoll: true,
      intervalMs: 2_500,
      mode: "fast",
    });
    expect(importSessionPollPolicy({ state: "review", idlePolls: 0 }).intervalMs).toBe(15_000);
    expect(importSessionPollPolicy({ state: "review", idlePolls: 1 }).intervalMs).toBe(30_000);
    expect(importSessionPollPolicy({ state: "review", idlePolls: 2 }).intervalMs).toBe(60_000);
    expect(importSessionPollPolicy({ state: "paused", idlePolls: 10 }).intervalMs).toBe(120_000);
    expect(importSessionPollPolicy({ state: "completed" })).toEqual({
      shouldPoll: false,
      intervalMs: null,
      mode: "stopped",
    });
    expect(importSessionPollPolicy({ state: "abandoned" }).shouldPoll).toBe(false);
    expect(importSessionPollPolicy({ state: "expired" }).shouldPoll).toBe(false);
    expect(importSessionPollPolicy({ state: "running", online: false }).shouldPoll).toBe(false);

    expect(isImportSessionActive("checking")).toBe(true);
    expect(isImportSessionActive("review")).toBe(false);
    expect(isImportSessionActionable({ state: "review", issues: 2 })).toBe(true);
    expect(isImportSessionActionable({ state: "review", issues: 0 })).toBe(false);
    expect(isImportSessionActionable({ state: "running", issues: 2 })).toBe(false);
    expect(canAbandonImportSession("review")).toBe(true);
    expect(canAbandonImportSession("abandoning")).toBe(false);
    expect(canAbandonImportSession("completed")).toBe(false);
  });

  test("error copy covers stale revision, changed payment split, permission loss, not found, and offline", () => {
    const stale = describeImportSessionError({
      error: Conflict.make({ reason: "revision_changed" }),
      locale: "en",
    });
    expect(stale.kind).toBe("stale_revision");
    expect(stale.message).toContain("This import changed on another device");
    expect(stale.shouldReload).toBe(true);

    const precond = describeImportSessionError({
      error: PreconditionFailed.make({ currentRevision: 4 }),
      locale: "cs",
    });
    expect(precond.kind).toBe("stale_revision");
    expect(precond.message).toContain("jiném zařízení");

    const splitChanged = describeImportSessionError({
      error: Conflict.make({ reason: "illegal_transition" }),
      locale: "en",
      action: "use_existing",
    });
    expect(splitChanged.kind).toBe("payment_split_changed");
    expect(splitChanged.message).toContain("payments on this invoice changed");
    expect(splitChanged.shouldReload).toBe(true);

    const forbidden = describeImportSessionError({
      error: Forbidden.make({ action: "import.run" }),
      locale: "en",
    });
    expect(forbidden.kind).toBe("permission_lost");

    const missing = describeImportSessionError({
      error: NotFound.make({ entity: "Document", id: uuid("999") }),
      locale: "en",
    });
    expect(missing.kind).toBe("not_found");

    const offline = describeImportSessionError({
      error: UiError.offline,
      locale: "en",
    });
    expect(offline.kind).toBe("offline");
    expect(offline.retryable).toBe(true);
  });
});

test("every reason the server can give is explained in words, in every language", () => {
  const codes = [
    "import.failed",
    "import.rates_unavailable",
    "import.document_cancelled",
    "import.payment_ambiguous",
    "import.saved_earlier",
    "import.tax_date_unsupported",
    "import.invalid_line",
    "import.invalid_exchange_rate",
    "import.field_not_editable",
    "conflict.illegal_transition",
    "vat.some_new_code",
  ];
  for (const locale of LOCALES) {
    const texts = Arr.map(codes, (code) => importSessionReasonText(code, locale));
    for (const [index, text] of texts.entries()) {
      expect(text).not.toContain(codes[index] ?? "");
      expect(text).toContain(" ");
    }
  }
});
