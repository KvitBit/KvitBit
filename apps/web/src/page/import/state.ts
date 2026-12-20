import { UiSchema } from "@effect/ui";
import {
  ImportExecuteResponse,
  ImportIncludeSchema,
  ImportInspectResponse,
  ImportProviderIdSchema,
  ImportStatus,
} from "@kvitbit/api-contract";
import { Api } from "@kvitbit/ui-port";
import { correctionPredecessorOf } from "@kvitbit/ui-port/view-models";
import * as Schema from "effect/Schema";
import { Failure } from "../../app/api";

const selection = Schema.Struct({
  provider: ImportProviderIdSchema,
  files: Schema.Array(Schema.instanceOf(File)),
  picker: Schema.Int,
  predecessor: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
});

const review = Schema.Struct({
  ...selection.fields,
  inspection: ImportInspectResponse,
  include: ImportIncludeSchema,
});

export const CopyFeedback = Schema.Literals(["idle", "copied", "failed"]);
export type CopyFeedback = typeof CopyFeedback.Type;

const StatusLookupError = Schema.Literals(["forbidden", "unavailable", "transport"]);

export const Wizard = Schema.Union([
  Schema.TaggedStruct("Choose", {}),
  Schema.TaggedStruct("Upload", {
    ...selection.fields,
    phase: Schema.Literals(["idle", "inspecting"]),
    failure: Schema.NullOr(Failure),
  }),
  Schema.TaggedStruct("Lossy", review.fields),
  Schema.TaggedStruct("Preview", {
    ...review.fields,
    details: Schema.Literals(["closed", "inline", "sheet"]),
    failure: Schema.NullOr(Failure),
    failureReason: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
    copyFeedback: Schema.optionalKey(CopyFeedback),
  }),
  Schema.TaggedStruct("Running", {
    ...review.fields,
    handle: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  }),
  Schema.TaggedStruct("Outcome", {
    rejectedBeforeAdmission: Schema.optionalKey(Schema.Boolean),
    multiple: Schema.optionalKey(Schema.Boolean),
    dismissed: Schema.String.pipe(Schema.Array, Schema.optionalKey),
    handle: Schema.NullOr(Schema.String),
    provider: Schema.NullOr(ImportProviderIdSchema),
    status: Schema.NullOr(ImportStatus),
    requestId: Schema.NullOr(Schema.String),
    delivery: Schema.NullOr(Api.DeliveryObservationSchema),
    statusLookupError: Schema.NullOr(StatusLookupError),
    fallbackReason: Schema.NullOr(Schema.String),
    recovered: Schema.Boolean,
    checking: Schema.Boolean,
    copyFeedback: CopyFeedback,
    preview: Schema.NullOr(review),
    warnings: ImportExecuteResponse.fields.warnings,
  }),
  Schema.TaggedStruct("Done", {
    result: ImportExecuteResponse,
    handle: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
    copyFeedback: Schema.optionalKey(CopyFeedback),
  }),
]).pipe(Schema.toTaggedUnion("_tag"));
export type Wizard = typeof Wizard.Type;

export const ImportMessage = UiSchema.TaggedEnum({
  Choose: { provider: ImportProviderIdSchema },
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
  Execute: {},
  Executed: {
    result: ImportExecuteResponse,
    handle: Schema.optionalKey(Schema.String),
  },
  PrepareFailed: { failure: Failure, reason: Schema.String },
  ExecuteUnconfirmed: {
    handle: Schema.NullOr(Schema.String),
    status: Schema.NullOr(ImportStatus),
    requestId: Schema.NullOr(Schema.String),
    delivery: Schema.NullOr(Api.DeliveryObservationSchema),
    statusLookupError: Schema.NullOr(StatusLookupError),
    fallbackReason: Schema.NullOr(Schema.String),
  },
  ExecuteFailed: { failure: Failure },
  RestoredPending: {
    after: Schema.optional(Schema.String),
    rejectedBeforeAdmission: Schema.optionalKey(Schema.Boolean),
    multiple: Schema.optionalKey(Schema.Boolean),
    dismissed: Schema.String.pipe(Schema.Array, Schema.optionalKey),
    handle: Schema.NullOr(Schema.String),
    provider: Schema.NullOr(ImportProviderIdSchema),
    status: Schema.NullOr(ImportStatus),
    requestId: Schema.NullOr(Schema.String),
    delivery: Schema.NullOr(Api.DeliveryObservationSchema),
    statusLookupError: Schema.NullOr(StatusLookupError),
  },
  NoPending: {},
  CheckStatus: {},
  StatusChecked: { reference: Schema.String, status: ImportStatus },
  StatusCheckFailed: {
    reference: Schema.String,
    error: StatusLookupError,
    requestId: Schema.NullOr(Schema.String),
  },
  ReturnToPreview: {},
  StartCorrection: {},
  CopyReference: { reference: Schema.String },
  CopiedReference: { copied: Schema.Boolean },
  NextPending: {},
  DismissOutcome: {},
  Restart: {},
});
export type ImportMessage = typeof ImportMessage.Type;

export const canReturnToImportPreview = (
  outcome: Extract<Wizard, { _tag: "Outcome" }>,
): boolean => {
  if (outcome.checking || outcome.preview === null || outcome.statusLookupError !== null)
    return false;
  const { status } = outcome;
  if (status?.state !== "prepared") return correctionPredecessorOf(status) !== null;
  return outcome.rejectedBeforeAdmission === true && status.committed === 0 && status.unknown === 0;
};
