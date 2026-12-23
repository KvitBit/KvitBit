import type { ImportIssue, ImportReplacePreview, ImportSessionView } from "@kvitbit/api-contract";
import {
  ContactId,
  CurrencyCode,
  DocumentId,
  ExpenseId,
  IsoDate,
  type Money,
  PaymentId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import type {
  AmbiguousPaymentIssue,
  ImportInspection,
  ImportSessionSummaryValue,
  InvalidFieldIssue,
  NumberTakenIssue,
  PossibleDuplicateIssue,
  SavedNumberIssue,
  UnreadableFileIssue,
  UnsupportedIssue,
} from "@kvitbit/ui-port/view-models";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

export const TEST_WORKSPACE: WorkspaceSummary = {
  id: WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "admin",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

export const money = (amount: string): Money => ({
  amount: BigDecimal.fromStringUnsafe(amount),
  currency: CurrencyCode.make("CZK"),
});

export const isoDate = (raw: string) => IsoDate.make(raw);

const uuid = (suffix: string) =>
  `01930000-0000-7000-8000-${Fn.pipe(suffix, Str.padStart(12, "0"))}`;
export const docId = (suffix: string) => DocumentId.make(uuid(suffix));
const payId = (suffix: string) => PaymentId.make(uuid(suffix));
export const contactId = (suffix: string) => ContactId.make(uuid(suffix));
export const expenseId = (suffix: string) => ExpenseId.make(uuid(suffix));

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

export const sampleInspectResult: ImportInspection = {
  detectedFiles: [],
  lossyWarnings: [],
  preview: {
    provider: "fakturoid",
    contactsTotal: 1,
    contactsNew: 0,
    contactsMatchedByIco: 1,
    invoicesCount: 1,
    proformasCount: 0,
    paymentsCount: 1,
    expensesCount: 0,
    warnings: [],
  },
};

export const sampleLossyResult: ImportInspection = {
  ...sampleInspectResult,
  detectedFiles: [
    {
      name: "summary.csv",
      format: "fakturoid_invoices_csv",
      category: "invoices",
      lossy: true,
    },
  ],
  lossyWarnings: [
    {
      fileName: "summary.csv",
      format: "fakturoid_invoices_csv",
      title: "Incomplete format",
      summary: "Use XML for line items",
      missing: ["Line items"],
      recommendation: "Use XML",
    },
  ],
  preview: {
    ...sampleInspectResult.preview,
    contactsTotal: 0,
    contactsMatchedByIco: 0,
    invoicesCount: 0,
    paymentsCount: 0,
  },
};

const sampleDoc = (
  overrides?: Partial<NumberTakenIssue["imported"]>,
): NumberTakenIssue["imported"] => ({
  id: null,
  number: "FV-2026-042",
  customer: "Studio Lípa",
  issuedOn: isoDate("2026-12-01"),
  dueOn: isoDate("2026-12-15"),
  total: money("12400"),
  vat: money("2152.07"),
  lines: [
    { description: "Design sprint", quantity: "1", unitPrice: "10247.93", ratePercent: "21" },
  ],
  ...overrides,
});

export const sampleNumberTaken = (overrides?: Partial<NumberTakenIssue>): NumberTakenIssue => ({
  _tag: "NumberTaken",
  item: {
    key: "document:inv-42",
    kind: "document",
    number: "FV-2026-042",
    name: "Studio Lípa",
    total: money("12400"),
    date: isoDate("2026-12-01"),
  },
  dependents: [
    {
      key: "payment:p-1",
      kind: "payment",
      number: null,
      name: "Studio Lípa",
      total: money("5000"),
      date: isoDate("2026-12-04"),
    },
    {
      key: "payment:p-2",
      kind: "payment",
      number: null,
      name: "Studio Lípa",
      total: money("7400"),
      date: isoDate("2026-12-14"),
    },
  ],
  imported: sampleDoc(),
  existing: sampleDoc({ id: docId("42"), dueOn: isoDate("2026-12-22") }),
  differences: ["dueOn"],
  payments: [
    {
      key: "payment:p-1",
      payment: { id: null, amount: money("5000"), paidOn: isoDate("2026-12-04"), note: null },
      effect: "already_recorded",
    },
    {
      key: "payment:p-2",
      payment: { id: null, amount: money("7400"), paidOn: isoDate("2026-12-14"), note: null },
      effect: "add",
    },
  ],
  outstandingAfter: money("0"),
  canEditNumber: true,
  ...overrides,
});

export const samplePossibleDuplicate = (): PossibleDuplicateIssue => ({
  _tag: "PossibleDuplicate",
  item: {
    key: "document:inv-dup",
    kind: "document",
    number: "FV-2026-042",
    name: "Studio Lípa",
    total: money("12400"),
    date: isoDate("2026-12-01"),
  },
  dependents: [],
  imported: sampleDoc(),
  existing: sampleDoc({ id: docId("19"), number: "FV-2026-019" }),
  differences: ["number"],
  payments: [
    {
      key: "payment:p-dup",
      payment: { id: null, amount: money("7400"), paidOn: isoDate("2026-12-14"), note: null },
      effect: "review",
    },
  ],
  outstandingAfter: money("7400"),
  canEditNumber: false,
});

export const sampleSavedNumber = (overrides?: Partial<SavedNumberIssue>): SavedNumberIssue => ({
  _tag: "SavedWithDifferentNumber",
  item: {
    key: "document:saved-58",
    kind: "document",
    number: "FV-2026-058",
    name: "Studio Lípa",
    total: money("12400"),
    date: isoDate("2026-12-01"),
  },
  dependents: [
    {
      key: "payment:sp-1",
      kind: "payment",
      number: null,
      name: "Studio Lípa",
      total: money("5000"),
      date: isoDate("2026-12-04"),
    },
  ],
  saved: sampleDoc({ id: docId("58"), number: "FV-2026-058" }),
  holder: sampleDoc({
    id: docId("42"),
    number: "FV-2026-042",
    customer: "Jan Novák",
    total: money("8000"),
    issuedOn: isoDate("2026-11-12"),
  }),
  sourceNumber: "FV-2026-042",
  possibleDuplicate: false,
  canEditNumber: true,
  ...overrides,
});

export const sampleAmbiguousPayment = (
  overrides?: Partial<AmbiguousPaymentIssue>,
): AmbiguousPaymentIssue => ({
  _tag: "AmbiguousPayment",
  item: {
    key: "payment:amb-1",
    kind: "payment",
    number: "FV-2026-019",
    name: "Studio Lípa",
    total: money("5000"),
    date: isoDate("2026-12-04"),
  },
  dependents: [],
  document: {
    id: docId("19"),
    number: "FV-2026-019",
    customer: "Studio Lípa",
    total: money("12400"),
    outstanding: money("7400"),
  },
  imported: { id: null, amount: money("5000"), paidOn: isoDate("2026-12-04"), note: "Deposit" },
  existing: {
    id: payId("101"),
    amount: money("5000"),
    paidOn: isoDate("2026-12-05"),
    note: "Deposit",
  },
  outstandingIfSeparate: money("2400"),
  overpaysBy: null,
  ...overrides,
});

export const sampleInvalidDate = (overrides?: Partial<InvalidFieldIssue>): InvalidFieldIssue => ({
  _tag: "InvalidField",
  item: {
    key: "document:inv-51",
    kind: "document",
    number: "FV-2026-051",
    name: "Jan Novák",
    total: money("8000"),
    date: isoDate("2026-11-12"),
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
      date: isoDate("2026-11-14"),
    },
    {
      key: "document:inv-53",
      kind: "document",
      number: "FV-2026-053",
      name: "Eva Malá",
      total: money("6500"),
      date: isoDate("2026-11-16"),
    },
  ],
  ...overrides,
});

export const sampleUnsupported = (overrides?: Partial<UnsupportedIssue>): UnsupportedIssue => ({
  _tag: "Unsupported",
  item: {
    key: "document:unsup-1",
    kind: "document",
    number: "CN-2026-009",
    name: "Studio Lípa",
    total: money("1200"),
    date: isoDate("2026-12-02"),
  },
  dependents: [],
  reason: "import.unsupported_document_type",
  fileId: "file-invoices",
  ...overrides,
});

export const sampleUnreadableFile = (
  overrides?: Partial<UnreadableFileIssue>,
): UnreadableFileIssue => ({
  _tag: "UnreadableFile",
  fileId: "file-invoices",
  fileName: "invoices.xml",
  reason: "incomplete",
  contents: "invoices",
  ...overrides,
});

export const sampleReplacePreviewOk: typeof ImportReplacePreview.Type = {
  problem: null,
  ready: [
    {
      key: "document:new-1",
      kind: "document",
      number: "FV-2026-099",
      name: "Studio Lípa",
      total: money("4000"),
      date: isoDate("2026-12-10"),
    },
  ],
  alreadyImported: [
    {
      key: "document:old-1",
      kind: "document",
      number: "FV-2026-001",
      name: "Jan Novák",
      total: money("2000"),
      date: isoDate("2026-12-01"),
    },
  ],
  onHold: [],
  skipped: [],
};

export const sampleReplacePreviewWrong: typeof ImportReplacePreview.Type = {
  problem: { reason: "wrong_contents", contents: "contacts" },
  ready: [],
  alreadyImported: [],
  onHold: [],
  skipped: [],
};

export const makeSessionView = (overrides?: Partial<ImportSessionView>): ImportSessionView => ({
  id: "sess-1",
  provider: "fakturoid",
  state: "review",
  revision: 3,
  startedAt: "2026-12-20T10:00:00.000Z",
  lastActiveAt: "2026-12-20T14:30:00.000Z",
  openUntil: "2027-01-19T14:30:00.000Z",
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
    { id: "file-invoices", name: "invoices.xml", status: "ok", contents: "invoices", items: 20 },
    { id: "file-contacts", name: "contacts.xml", status: "ok", contents: "contacts", items: 18 },
  ],
  notAdded: [],
  reference: "imp-ref-mobile-001",
  ...overrides,
});

export const makeSessionSummary = (
  overrides?: Partial<ImportSessionSummaryValue>,
): ImportSessionSummaryValue => ({
  id: "sess-1",
  provider: "fakturoid",
  state: "review",
  revision: 3,
  startedAt: "2026-12-20T10:00:00.000Z",
  lastActiveAt: "2026-12-20T14:30:00.000Z",
  openUntil: "2027-01-19T14:30:00.000Z",
  closedAt: null,
  total: 60,
  settled: 56,
  issues: 2,
  ...overrides,
});

export const makeCompletedSession = (
  notAdded: ImportSessionView["notAdded"] = [],
): ImportSessionView =>
  makeSessionView({
    state: "completed",
    revision: 6,
    openUntil: null,
    closedAt: "2026-12-20T15:00:00.000Z",
    settled: 60,
    issues: 0,
    open: [],
    files: [],
    counts: {
      contact: { ...zeroKindCounts, total: 18, added: 18 },
      document: { ...zeroKindCounts, total: 20, added: notAdded.length > 0 ? 18 : 20 },
      expense: { ...zeroKindCounts, total: 9, added: 9 },
      payment: { ...zeroKindCounts, total: 13, added: notAdded.length > 0 ? 12 : 13 },
    },
    notAdded,
  });

export const allIssueTagsFixture = (): ReadonlyArray<ImportIssue> => [
  sampleNumberTaken(),
  samplePossibleDuplicate(),
  sampleSavedNumber(),
  sampleAmbiguousPayment(),
  sampleInvalidDate(),
  sampleUnsupported(),
  sampleUnreadableFile(),
];
