/** Import session wire contract (ADR 0019): durable imports that stay open until every item settles. */

import {
  ContactId,
  DocumentId,
  ExpenseId,
  IsoDate,
  Money,
  PaymentId,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { ImportFilePayload, ImportIncludeSchema, ImportProviderIdSchema } from "./importShared";

export const ImportItemKindSchema = Schema.Literals(["contact", "document", "expense", "payment"]);

/** `kind:externalId`, stable while a file is replaced. Opaque to clients. */
const ImportItemKey = Schema.NonEmptyString;

export const ImportSessionState = Schema.Literals([
  "running", // independent items are being imported
  "checking", // a save lost its acknowledgement; the server is settling it from proof
  "review", // only items that need a decision remain
  "paused", // the importer lost a permission this import needs
  "abandoning",
  "completed",
  "abandoned",
  "expired",
]);

export const ImportItemOutcome = Schema.Literals([
  "pending",
  "saving",
  "added",
  "matched",
  "already_recorded",
  "skipped",
  "held",
  "not_imported", // the session closed before this item settled
]);

const KindCounts = Schema.Struct({
  total: Schema.Int,
  added: Schema.Int,
  matched: Schema.Int,
  alreadyRecorded: Schema.Int,
  skipped: Schema.Int,
  held: Schema.Int,
  waiting: Schema.Int, // pending and saving
  notImported: Schema.Int,
});

/** How an item is named in lists. */
const ItemLabel = Schema.Struct({
  key: ImportItemKey,
  kind: ImportItemKindSchema,
  number: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String), // customer, supplier or contact
  total: Schema.NullOr(Money),
  date: Schema.NullOr(IsoDate), // issue date, or the payment date
});

const ComparedLine = Schema.Struct({
  description: Schema.String,
  quantity: Schema.NullOr(Schema.String),
  unitPrice: Schema.String,
  ratePercent: Schema.String,
});

/** One side of the invoice comparison. */
export const ImportComparedDocument = Schema.Struct({
  id: Schema.NullOr(DocumentId), // null for the imported side before it is saved
  number: Schema.String,
  customer: Schema.String,
  issuedOn: IsoDate,
  dueOn: IsoDate,
  total: Money,
  vat: Money,
  lines: Schema.Array(ComparedLine),
});

export const ImportComparedField = Schema.Literals([
  "number",
  "customer",
  "currency",
  "issuedOn",
  "dueOn",
  "total",
]);

export const ImportComparedPayment = Schema.Struct({
  id: Schema.NullOr(PaymentId),
  amount: Money,
  paidOn: IsoDate,
  note: Schema.NullOr(Schema.String),
});

/** What confirming a match does to each imported payment (rule I4). */
export const ImportPaymentEffect = Schema.Struct({
  key: ImportItemKey,
  payment: ImportComparedPayment,
  effect: Schema.Literals(["add", "already_recorded", "review"]),
});

export const ImportEditableField = Schema.Literals([
  "number",
  "issuedOn",
  "dueOn",
  "taxableSupplyOn",
  "paidOn",
  "amount",
  "total",
  "name",
  "ico",
  "dic",
]);

const HeldItem = {
  item: ItemLabel,
  dependents: Schema.Array(ItemLabel), // items held because this one is
};

const documentConflict = {
  ...HeldItem,
  imported: ImportComparedDocument,
  existing: ImportComparedDocument,
  differences: Schema.Array(ImportComparedField),
  payments: Schema.Array(ImportPaymentEffect),
  outstandingAfter: Money, // on the existing document once `add` payments are recorded
  canEditNumber: Schema.Boolean,
};

export const ImportIssue = Schema.Union([
  Schema.TaggedStruct("NumberTaken", documentConflict),
  Schema.TaggedStruct("PossibleDuplicate", documentConflict),
  /** An earlier importer saved the document, then its number update failed (rule I3). */
  Schema.TaggedStruct("SavedWithDifferentNumber", {
    ...HeldItem,
    saved: ImportComparedDocument,
    holder: ImportComparedDocument.pipe(Schema.NullOr), // the document using the source number
    sourceNumber: Schema.String,
    possibleDuplicate: Schema.Boolean, // saved and holder share customer, currency, total and issue date
    canEditNumber: Schema.Boolean,
  }),
  Schema.TaggedStruct("AmbiguousPayment", {
    ...HeldItem,
    document: Schema.Struct({
      id: DocumentId,
      number: Schema.String,
      customer: Schema.String,
      total: Money,
      outstanding: Money,
    }),
    imported: ImportComparedPayment,
    existing: ImportComparedPayment.pipe(Schema.NullOr), // null when it is held only for overpaying
    outstandingIfSeparate: Money,
    overpaysBy: Schema.NullOr(Money),
  }),
  Schema.TaggedStruct("InvalidField", {
    ...HeldItem,
    field: ImportEditableField,
    sourceValue: Schema.NullOr(Schema.String), // verbatim, e.g. "2026-11-31"
    reason: Schema.String, // an IssueCode or `import.*` code
    sameProblem: Schema.Array(ItemLabel), // other held items with this field and source value
  }),
  /** Cannot be fixed field by field. The person can skip it or replace its file. */
  Schema.TaggedStruct("Unsupported", {
    ...HeldItem,
    reason: Schema.String,
    fileId: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("UnreadableFile", {
    fileId: Schema.String,
    fileName: Schema.String,
    reason: Schema.Literals(["incomplete", "unrecognized", "empty"]),
    contents: Schema.Literals(["contacts", "invoices", "expenses", "mixed", "unknown"]),
  }),
]);
export type ImportIssue = typeof ImportIssue.Type;

export const ImportSessionFile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.Literals(["ok", "needs_replacement"]),
  contents: Schema.Literals(["contacts", "invoices", "expenses", "mixed", "unknown"]),
  items: Schema.Int,
});

const summaryFields = {
  id: Schema.String,
  provider: ImportProviderIdSchema,
  state: ImportSessionState,
  revision: Schema.Int,
  startedAt: Schema.String,
  lastActiveAt: Schema.String,
  openUntil: Schema.NullOr(Schema.String), // null while running and once closed
  closedAt: Schema.NullOr(Schema.String),
  total: Schema.Int,
  settled: Schema.Int, // added + matched + alreadyRecorded + skipped
  issues: Schema.Int,
};
export const ImportSessionSummary = Schema.Struct(summaryFields);

export const ImportSessionView = Schema.Struct({
  ...summaryFields,
  counts: Schema.Struct({
    contact: KindCounts,
    document: KindCounts,
    expense: KindCounts,
    payment: KindCounts,
  }),
  open: Schema.Array(ImportIssue), // in source order
  checking: Schema.NullOr(
    Schema.Struct({
      item: ItemLabel,
      document: Schema.NullOr(DocumentId), // the saved document a checked payment belongs to
      checkedAt: Schema.String,
    }),
  ),
  files: Schema.Array(ImportSessionFile), // empty once closed
  /** Settled without creating a record, or left out when the session closed. */
  notAdded: Schema.Array(
    Schema.Struct({
      item: ItemLabel,
      outcome: Schema.Literals(["matched", "already_recorded", "skipped", "not_imported"]),
      record: Schema.NullOr(
        Schema.Union([
          Schema.Struct({ document: DocumentId }),
          Schema.Struct({ contact: ContactId }),
          Schema.Struct({ expense: ExpenseId }),
        ]),
      ),
    }),
  ),
  reference: Schema.String, // support reference
});
export type ImportSessionView = typeof ImportSessionView.Type;

const edit = Schema.Struct({ field: ImportEditableField, value: Schema.String });

export const ImportResolution = Schema.Union([
  /** Use the existing document. `payments` echoes the effects the person saw (rule I4). */
  Schema.TaggedStruct("UseExisting", {
    key: ImportItemKey,
    document: DocumentId,
    payments: Schema.Array(
      Schema.Struct({ key: ImportItemKey, effect: ImportPaymentEffect.fields.effect }),
    ),
  }),
  Schema.TaggedStruct("ImportSeparately", { key: ImportItemKey }), // PossibleDuplicate only
  Schema.TaggedStruct("Edit", { key: ImportItemKey, edits: Schema.NonEmptyArray(edit) }),
  Schema.TaggedStruct("KeepSavedNumber", { key: ImportItemKey }),
  Schema.TaggedStruct("ChangeSavedNumber", { key: ImportItemKey, number: Schema.NonEmptyString }),
  Schema.TaggedStruct("SamePayment", { key: ImportItemKey, payment: PaymentId }),
  /** `overpaysBy` echoes the warning shown, and is required when the payment overpays. */
  Schema.TaggedStruct("SeparatePayment", {
    key: ImportItemKey,
    overpaysBy: Schema.optionalKey(Money),
  }),
  Schema.TaggedStruct("Skip", { key: ImportItemKey }), // also skips its dependents
]);
export type ImportResolution = typeof ImportResolution.Type;

export const ImportSessionStartInput = Schema.Struct({
  requestKey: Schema.NonEmptyString,
  provider: ImportProviderIdSchema,
  files: Schema.NonEmptyArray(ImportFilePayload),
  include: Schema.optionalKey(ImportIncludeSchema),
});

export const ImportResolveInput = Schema.Struct({
  revision: Schema.Int,
  resolutions: Schema.NonEmptyArray(ImportResolution),
});

/** Validates without saving: inline field errors, number availability and bulk previews. */
export const ImportCheckInput = Schema.Struct({
  resolutions: Schema.NonEmptyArray(ImportResolution),
});
export const ImportCheckResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      key: ImportItemKey,
      problem: Schema.NullOr(
        Schema.Struct({ field: Schema.NullOr(ImportEditableField), reason: Schema.String }),
      ),
    }),
  ),
});

export const ImportReplaceFileInput = Schema.Struct({
  revision: Schema.Int,
  file: ImportFilePayload,
});
export const ImportReplacePreview = Schema.Struct({
  /** Null when the file can be used. */
  problem: Schema.NullOr(
    Schema.Struct({
      reason: Schema.Literals(["incomplete", "unrecognized", "empty", "wrong_contents"]),
      contents: Schema.Literals(["contacts", "invoices", "expenses", "mixed", "unknown"]),
    }),
  ),
  ready: Schema.Array(ItemLabel),
  alreadyImported: Schema.Array(ItemLabel),
  onHold: Schema.Array(ItemLabel),
  /** Rows the person skipped, and rows that depend on one. */
  skipped: Schema.Array(ItemLabel),
});

export const ImportSessionRevisionInput = Schema.Struct({ revision: Schema.Int });
