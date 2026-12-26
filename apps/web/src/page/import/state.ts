import { UiSchema } from "@effect/ui";
import {
  ImportEditableField,
  ImportIncludeSchema,
  ImportInspectResponse,
  ImportItemKindSchema,
  ImportProviderIdSchema,
  ImportReplacePreview,
  ImportResolution,
  ImportSessionSummary,
  ImportSessionView,
} from "@kvitbit/api-contract";
import { IsoDate, Money } from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { Failure } from "../../app/api";

const CopyFeedback = Schema.Literals(["idle", "copied", "failed"]);

const SessionErrorKind = Schema.Literals([
  "stale_revision",
  "payment_split_changed",
  "permission_lost",
  "not_found",
  "offline",
  "unavailable",
  "rate_limited",
  "payload_too_large",
  "unexpected",
]);

export const SessionError = Schema.Struct({
  kind: SessionErrorKind,
  message: Schema.String,
  shouldReload: Schema.Boolean,
  reloadLabel: Schema.NullOr(Schema.String),
  retryable: Schema.Boolean,
});
export type SessionError = typeof SessionError.Type;

export const SessionActionKind = Schema.Literals([
  "use_existing",
  "resolve",
  "replace_file",
  "abandon",
]);
export type SessionActionKind = typeof SessionActionKind.Type;

const AmbiguousChoice = Schema.Literals(["same", "separate", "skip"]);

const FilePreviewGroupKind = Schema.Literals(["ready", "already_imported", "on_hold", "skipped"]);

const CheckResultItem = Schema.Struct({
  key: Schema.NonEmptyString,
  problem: Schema.NullOr(
    Schema.Struct({
      field: Schema.NullOr(ImportEditableField),
      reason: Schema.String,
    }),
  ),
});

const ImportItemLabelSchema = Schema.Struct({
  key: Schema.NonEmptyString,
  kind: ImportItemKindSchema,
  number: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  total: Schema.NullOr(Money),
  date: Schema.NullOr(IsoDate),
});

export const IssueDraft = Schema.Struct({
  issueId: Schema.String,
  linesExpanded: Schema.Boolean,
  editingInvoiceNumber: Schema.Boolean,
  savedNumberEditing: Schema.Boolean,
  reviewDuplicateExpanded: Schema.Boolean,
  textValue: Schema.String,
  textDirty: Schema.Boolean,
  checkSeq: Schema.Int,
  checking: Schema.Boolean,
  checkResults: Schema.Array(CheckResultItem),
  paymentChoice: Schema.NullOr(AmbiguousChoice),
  bulkPreview: Schema.Boolean,
  bulkSelectedKeys: Schema.Array(Schema.String),
  replaceFileId: Schema.NullOr(Schema.String),
  replaceFile: Schema.NullOr(Schema.instanceOf(File)),
  replaceFilePicker: Schema.Int,
  replacePreviewing: Schema.Boolean,
  replacePreview: Schema.NullOr(ImportReplacePreview),
  expandedPreviewGroups: Schema.Array(FilePreviewGroupKind),
});
export type IssueDraft = typeof IssueDraft.Type;

export const emptyIssueDraft = (issueId: string): IssueDraft => ({
  issueId,
  linesExpanded: false,
  editingInvoiceNumber: false,
  savedNumberEditing: false,
  reviewDuplicateExpanded: false,
  textValue: "",
  textDirty: false,
  checkSeq: 0,
  checking: false,
  checkResults: [],
  paymentChoice: null,
  bulkPreview: false,
  bulkSelectedKeys: [],
  replaceFileId: null,
  replaceFile: null,
  replaceFilePicker: 0,
  replacePreviewing: false,
  replacePreview: null,
  expandedPreviewGroups: [],
});

const selection = Schema.Struct({
  provider: ImportProviderIdSchema,
  files: Schema.Array(Schema.instanceOf(File)),
  picker: Schema.Int,
});

const review = Schema.Struct({
  ...selection.fields,
  inspection: ImportInspectResponse,
  include: ImportIncludeSchema,
});

export const Wizard = Schema.Union([
  Schema.TaggedStruct("Choose", {
    sessions: Schema.Array(ImportSessionSummary),
    sessionsLoading: Schema.Boolean,
    sessionsError: Schema.NullOr(SessionError),
  }),
  Schema.TaggedStruct("Upload", {
    ...selection.fields,
    phase: Schema.Literals(["idle", "inspecting"]),
    failure: Schema.NullOr(Failure),
  }),
  Schema.TaggedStruct("Lossy", review.fields),
  Schema.TaggedStruct("Preview", {
    ...review.fields,
    details: Schema.Literals(["closed", "inline", "sheet"]),
    starting: Schema.Boolean,
    requestKey: Schema.NullOr(Schema.String),
    startError: Schema.NullOr(SessionError),
  }),
  Schema.TaggedStruct("Session", {
    sessionId: Schema.String,
    session: Schema.NullOr(ImportSessionView),
    loading: Schema.Boolean,
    loadError: Schema.NullOr(SessionError),
    online: Schema.Boolean,
    idlePolls: Schema.Int,
    resumedItem: Schema.NullOr(ImportItemLabelSchema),
    acknowledged: Schema.Boolean,
    detailsOpen: Schema.Boolean,
    copyFeedback: CopyFeedback,
    notImportedExpanded: Schema.Boolean,
    confirmingAbandon: Schema.Boolean,
    activeIssueId: Schema.NullOr(Schema.String),
    draft: Schema.NullOr(IssueDraft),
    mutating: Schema.Boolean,
    refetching: Schema.Boolean,
    needsRefetch: Schema.Boolean,
    actionError: Schema.NullOr(SessionError),
  }),
]).pipe(Schema.toTaggedUnion("_tag"));
export type Wizard = typeof Wizard.Type;

export type ChooseWizard = Extract<Wizard, { readonly _tag: "Choose" }>;
export type UploadWizard = Extract<Wizard, { readonly _tag: "Upload" }>;
export type LossyWizard = Extract<Wizard, { readonly _tag: "Lossy" }>;
export type PreviewWizard = Extract<Wizard, { readonly _tag: "Preview" }>;
export type SessionWizard = Extract<Wizard, { readonly _tag: "Session" }>;

export const initialChoose = (
  sessions: ReadonlyArray<typeof ImportSessionSummary.Type> = [],
): ChooseWizard => ({
  _tag: "Choose",
  sessions,
  sessionsLoading: false,
  sessionsError: null,
});

export const initialSessionState = ({
  sessionId,
  session = null,
  activeIssueId = null,
  loading = session === null,
  online = true,
}: {
  readonly sessionId: string;
  readonly session?: ImportSessionView | null | undefined;
  readonly activeIssueId?: string | null | undefined;
  readonly loading?: boolean | undefined;
  readonly online?: boolean | undefined;
}): SessionWizard => ({
  _tag: "Session",
  sessionId,
  session,
  loading,
  loadError: null,
  online,
  idlePolls: 0,
  resumedItem: null,
  acknowledged: false,
  detailsOpen: false,
  copyFeedback: "idle",
  notImportedExpanded: false,
  confirmingAbandon: false,
  activeIssueId,
  draft: activeIssueId !== null ? emptyIssueDraft(activeIssueId) : null,
  mutating: false,
  refetching: false,
  needsRefetch: false,
  actionError: null,
});

export const LoadSource = Schema.Literals(["load", "poll", "refetch"]);
export type LoadSource = typeof LoadSource.Type;

export const ImportMessage = UiSchema.TaggedEnum({
  // Open imports & provider selection
  SessionsLoaded: { sessions: Schema.Array(ImportSessionSummary) },
  SessionsFailed: { error: SessionError },
  ReloadSessions: {},
  OpenSession: { sessionId: Schema.String },
  Choose: { provider: ImportProviderIdSchema },

  // Upload, inspect, lossy, preview & start
  AddFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  RemoveFile: { index: Schema.Int },
  Inspect: {},
  Inspected: { inspection: ImportInspectResponse },
  InspectFailed: { failure: Failure },
  AcceptLossy: {},
  ReplaceLossy: {},
  Back: {},
  SetDetails: { details: Schema.Literals(["closed", "inline", "sheet"]) },
  Include: { category: Schema.Literals(["contacts", "documents", "payments", "expenses"]) },
  StartSession: {},
  SessionStarted: { session: ImportSessionView },
  SessionStartFailed: { requestKey: Schema.String, error: SessionError },

  // Session lifecycle, polling & details
  SessionLoaded: {
    sessionId: Schema.String,
    session: ImportSessionView,
    source: LoadSource,
  },
  SessionLoadFailed: {
    sessionId: Schema.String,
    error: SessionError,
    source: LoadSource,
  },
  PollTick: { sessionId: Schema.String },
  RefetchSession: {},
  OnlineChanged: { online: Schema.Boolean },
  SessionAcknowledged: { sessionId: Schema.String },
  BackToImports: {},
  ToggleDetails: {},
  CopyReference: { reference: Schema.String },
  CopiedReference: { copied: Schema.Boolean },
  ToggleNotImported: {},
  OpenAbandon: {},
  CancelAbandon: {},
  ConfirmAbandon: {},
  SessionAbandoned: { sessionId: Schema.String, session: ImportSessionView },
  SessionActionFailed: {
    sessionId: Schema.String,
    action: SessionActionKind,
    error: SessionError,
  },

  // Issue screens & interactions
  OpenIssue: { issueId: Schema.String },
  CloseIssue: {},
  ToggleCompareLines: {},
  ToggleEditInvoiceNumber: { open: Schema.Boolean },
  ToggleSavedNumberEdit: { open: Schema.Boolean },
  ExpandPossibleDuplicate: {},
  ChangeDraftText: { value: Schema.String },
  CheckFinished: {
    sessionId: Schema.String,
    issueId: Schema.String,
    seq: Schema.Int,
    results: Schema.Array(CheckResultItem),
  },
  CheckFailed: {
    sessionId: Schema.String,
    issueId: Schema.String,
    seq: Schema.Int,
  },
  SelectPaymentChoice: { choice: AmbiguousChoice },
  OpenBulkPreview: {},
  CloseBulkPreview: {},
  ToggleBulkKey: { key: Schema.String },
  OpenUnsupportedFileReplace: { fileId: Schema.String },
  ChooseReplacementFile: { file: Schema.instanceOf(File) },
  FilePreviewLoaded: {
    sessionId: Schema.String,
    issueId: Schema.String,
    preview: ImportReplacePreview,
  },
  FilePreviewFailed: {
    sessionId: Schema.String,
    issueId: Schema.String,
    error: SessionError,
  },
  TogglePreviewGroup: { kind: FilePreviewGroupKind },
  ConfirmReplaceFile: {},
  SubmitResolutions: {
    action: Schema.Literals(["use_existing", "resolve"]),
    resolutions: Schema.Array(ImportResolution),
  },
  SessionResolved: { sessionId: Schema.String, session: ImportSessionView },
});
export type ImportMessage = typeof ImportMessage.Type;
