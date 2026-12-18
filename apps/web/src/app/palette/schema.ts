/**
 * The command palette's shell state and message fields (Schemas, like the rest of the root
 * Model). The device snapshot is held only while the palette is open; the search index is
 * derived from it in `rows.ts`, never stored.
 */

import {
  ContactId,
  ContactInput,
  ContactView,
  DocumentId,
  DocumentInput,
  DocumentKind,
  DocumentStatus,
  DocumentSummary,
  ExpenseId,
  ExpenseSummary,
  PriceListItemId,
  PriceListItemView,
  TemplateId,
} from "@kvitbit/domain/contract";
import { COMMAND_IDS, Recent } from "@kvitbit/ui-port/commands";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";

import { Failure } from "../api";
import { RunOutcome } from "./run/contract";

export const CommandIdSchema = Schema.Literals(COMMAND_IDS);

const DocumentFacts = Schema.Struct({
  status: Schema.NullOr(DocumentStatus),
  kind: Schema.NullOr(DocumentKind),
  locked: Schema.Boolean,
  settled: Schema.Boolean,
});

export const SubjectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("document"),
    id: DocumentId,
    revision: Schema.NullOr(Schema.Int),
    facts: DocumentFacts,
  }),
  Schema.Struct({ kind: Schema.Literal("contact"), id: ContactId, archived: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("expense"),
    id: ExpenseId,
    revision: Schema.NullOr(Schema.Int),
  }),
  Schema.Struct({
    kind: Schema.Literal("priceListItem"),
    id: PriceListItemId,
    name: Schema.String,
    archived: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("template"), id: TemplateId }),
]);

export const PaletteRecordSchema = Schema.Union([
  Schema.TaggedStruct("Confirmed", { subject: SubjectSchema }),
  Schema.TaggedStruct("Pending", {
    intentId: Schema.String,
    kind: Schema.Literals(["Contact", "Document"]),
  }),
]);

/** `LocalSnapshot` as a Schema (rows stay open structs, as storage returns them). */
export const PaletteSnapshot = Schema.Struct({
  contacts: Schema.Array(ContactView),
  documents: Schema.Array(DocumentSummary),
  expenses: Schema.Array(ExpenseSummary),
  priceListItems: Schema.Array(PriceListItemView),
  pendingCreates: Schema.Array(
    Schema.Union([
      Schema.TaggedStruct("Contact", { intentId: Schema.String, input: ContactInput }),
      Schema.TaggedStruct("Document", { intentId: Schema.String, input: DocumentInput }),
    ]),
  ),
  incomplete: Schema.Array(
    Schema.Literals(["contacts", "priceListItems", "expenses", "documents", "bankMovements"]),
  ),
});
export type PaletteSnapshot = typeof PaletteSnapshot.Type;

/** Server rows found for a typed query, merged over the snapshot while it is current. */
export const RemoteRows = Schema.Struct({
  query: Schema.String,
  contacts: Schema.Array(ContactView),
  documents: Schema.Array(DocumentSummary),
  priceListItems: Schema.Array(PriceListItemView),
});
export type RemoteRows = typeof RemoteRows.Type;

export const emptyRemote: RemoteRows = {
  query: "",
  contacts: [],
  documents: [],
  priceListItems: [],
};

/** A record drilled into: its actions replace the results until Backspace or Escape. */
export const RecordFocus = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  record: PaletteRecordSchema,
});
export type RecordFocus = typeof RecordFocus.Type;

/** What a `Run` command collected so far: its record and the parameter values. */
const Pending = {
  command: CommandIdSchema,
  subject: Schema.NullOr(SubjectSchema),
  values: Schema.Record(Schema.String, Schema.String),
};

/**
 * `Browse`: searching. `Params`: asking for parameter `index`. `Confirm`: the confirmation step.
 * `Running`: waiting for the runner.
 */
export const PaletteStep = Schema.Union([
  Schema.TaggedStruct("Browse", {}),
  Schema.TaggedStruct("Params", { ...Pending, index: Schema.Int }),
  Schema.TaggedStruct("Confirm", Pending),
  Schema.TaggedStruct("Running", Pending),
]);
export type PaletteStep = typeof PaletteStep.Type;

/**
 * The last run when it failed with a retryable error: running the same command on the same
 * record with the same values again reuses its request key, so a lost reply cannot apply twice.
 */
export const PaletteRetry = Schema.Struct({ ...Pending, requestKey: Schema.String });
export type PaletteRetry = typeof PaletteRetry.Type;

export const PaletteStatus = Schema.Union([
  Schema.TaggedStruct("Info", { text: Schema.String }),
  Schema.TaggedStruct("Failed", { failure: Failure }),
]);
export type PaletteStatus = typeof PaletteStatus.Type;

export const PaletteState = Schema.Struct({
  open: Schema.Boolean,
  query: Schema.String,
  /** The parameter step's input. */
  draft: Schema.String,
  selected: Schema.Int,
  record: Schema.NullOr(RecordFocus),
  step: PaletteStep,
  snapshot: Schema.NullOr(PaletteSnapshot),
  remote: RemoteRows,
  recents: Schema.Array(Recent),
  online: Schema.Boolean,
  status: Schema.NullOr(PaletteStatus),
  retry: Schema.NullOr(PaletteRetry),
  /** Guards replies of an earlier opening (load), query (remote search) or run. */
  loadSeq: Schema.Int,
  searchSeq: Schema.Int,
  runSeq: Schema.Int,
});
export type PaletteState = typeof PaletteState.Type;

export const initialPalette: PaletteState = {
  open: false,
  query: "",
  draft: "",
  selected: 0,
  record: null,
  step: { _tag: "Browse" },
  snapshot: null,
  remote: emptyRemote,
  recents: [],
  online: true,
  status: null,
  retry: null,
  loadSeq: 0,
  searchSeq: 0,
  runSeq: 0,
};

export const PaletteKey = Schema.Literals([
  "ArrowDown",
  "ArrowUp",
  "Home",
  "End",
  "Enter",
  "Escape",
  "Backspace",
]);
export type PaletteKey = typeof PaletteKey.Type;

/** Root `Message` cases of the palette (spread into `Message` in root.ts). */
export const PALETTE_MESSAGE_FIELDS = {
  PressedPaletteShortcut: {},
  ClickedPaletteTrigger: {},
  CancelledPalette: {},
  ChangedPaletteInput: { value: Schema.String },
  PressedPaletteKey: { key: PaletteKey },
  ClickedPaletteRow: { index: Schema.Int },
  ClickedPaletteConfirm: {},
  ClickedPaletteBack: {},
  LoadedPalette: {
    seq: Schema.Int,
    snapshot: Schema.NullOr(PaletteSnapshot),
    recents: Schema.Array(Recent),
    online: Schema.Boolean,
  },
  PaletteSearchDue: { seq: Schema.Int },
  GotPaletteRemote: { seq: Schema.Int, rows: RemoteRows },
  SavedPaletteRecents: { recents: Schema.Array(Recent) },
  ChangedPaletteOnline: { online: Schema.Boolean },
  PaletteRan: { seq: Schema.Int, outcome: RunOutcome, requestKey: Schema.String },
} as const;

export const PALETTE_MESSAGES: ReadonlySet<string> = new Set(Rec.keys(PALETTE_MESSAGE_FIELDS));
