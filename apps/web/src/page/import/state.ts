import { UiSchema } from "@effect/ui";
import {
  ImportExecuteResponse,
  ImportIncludeSchema,
  ImportInspectResponse,
  ImportProviderIdSchema,
} from "@kvitbit/api-contract";
import * as Schema from "effect/Schema";
import { Failure } from "../../app/api";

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
  }),
  Schema.TaggedStruct("Running", review.fields),
  Schema.TaggedStruct("Done", { result: ImportExecuteResponse }),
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
  Executed: { result: ImportExecuteResponse },
  ExecuteFailed: { failure: Failure },
  Restart: {},
});
export type ImportMessage = typeof ImportMessage.Type;
