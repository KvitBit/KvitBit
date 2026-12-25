/**
 * Export-only provider import endpoints (`imports` group): inspect (dry-run preview) and execute.
 */

import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { PayloadTooLarge, RateLimited } from "../edge-errors";
import { Authentication, EdgeGuard, WorkspaceMember } from "../security";
import { CoreErrors, WorkspaceParams } from "./shared";

export const ImportProviderIdSchema = Schema.Literals([
  "fakturoid",
  "idoklad",
  "vyfakturuj",
  "mpohoda",
  "superfaktura",
  "fakturaonline",
  "other",
]);

export const ImportFilePayload = Schema.Struct({
  name: Schema.NonEmptyString,
  content: Schema.String,
});

export const ImportIncludeSchema = Schema.Struct({
  contacts: Schema.Boolean,
  documents: Schema.Boolean,
  payments: Schema.Boolean,
  expenses: Schema.Boolean,
});

export const ImportInspectInput = Schema.Struct({
  provider: ImportProviderIdSchema,
  files: Schema.NonEmptyArray(ImportFilePayload),
});

export const ImportPrepareInput = Schema.Struct({
  provider: ImportProviderIdSchema,
  files: Schema.NonEmptyArray(ImportFilePayload),
  include: Schema.optionalKey(ImportIncludeSchema),
  predecessor: Schema.optionalKey(Schema.String),
});

export const ImportExecuteInput = Schema.Struct({
  ...ImportPrepareInput.fields,
  handle: Schema.optionalKey(Schema.String),
});

const ImportWarningSchema = Schema.Struct({
  entity: Schema.Literals(["contact", "document", "expense", "payment", "file"]),
  externalId: Schema.String,
  documentNumber: Schema.optional(Schema.String),
  contactName: Schema.optional(Schema.String),
  date: Schema.optional(Schema.String),
  total: Schema.optional(Schema.String),
  code: Schema.String,
  message: Schema.String,
});

const Counts = Schema.Struct({
  selected: Schema.Int,
  fulfilled: Schema.Int,
  skipped: Schema.Int,
  blocked: Schema.Int,
  stopped: Schema.Int,
  pending: Schema.Int,
  inProgress: Schema.Int,
});
export const ImportStatus = Schema.Struct({
  ...Counts.fields,
  warnings: ImportWarningSchema.pipe(Schema.Array, Schema.optionalKey),
  phase: Schema.optionalKey(Schema.Literals(["finalization"])),
  parserRejections: Schema.optionalKey(Schema.Int),
  state: Schema.Literals(["prepared", "running", "completed", "stopped", "unresolved"]),
  reference: Schema.String,
  attemptId: Schema.optionalKey(Schema.String),
  predecessor: Schema.optionalKey(Schema.String),
  action: Schema.Literals(["wait", "review", "reconcile", "support", "done"]),
  committed: Schema.Int,
  created: Schema.Int,
  skipReasons: Schema.Array(Schema.Struct({ reason: Schema.String, count: Schema.Int })),
  unknown: Schema.Int,
  replayed: Schema.Int,
  matched: Schema.Int,
  byKind: Schema.Struct({ contact: Counts, document: Counts, expense: Counts, payment: Counts }),
  operation: Schema.optionalKey(Schema.String),
  itemKind: Schema.optionalKey(Schema.String),
  itemOrdinal: Schema.optionalKey(Schema.Int),
  reason: Schema.optionalKey(Schema.String),
  lastConfirmed: Schema.optionalKey(Schema.String),
  failureClass: Schema.optionalKey(Schema.String),
  retryAfterSeconds: Schema.optionalKey(Schema.Finite),
  updatedAt: Schema.String,
});

const DetectedFileSchema = Schema.Struct({
  name: Schema.String,
  format: Schema.Literals([
    "fakturoid_xml",
    "fakturoid_invoices_csv",
    "pohoda_xml",
    "isdoc_xml",
    "contacts_csv",
    "vcard",
    "unknown",
  ]),
  category: Schema.Literals(["contacts", "invoices", "expenses", "mixed", "unknown"]),
  lossy: Schema.Boolean,
  lossyReason: Schema.optional(Schema.String),
});

const LossyFormatWarningSchema = Schema.Struct({
  fileName: Schema.String,
  format: DetectedFileSchema.fields.format,
  title: Schema.String,
  summary: Schema.String,
  missing: Schema.Array(Schema.String),
  recommendation: Schema.String,
});

const ImportPreviewSchema = Schema.Struct({
  provider: ImportProviderIdSchema,
  contactsTotal: Schema.Int,
  contactsNew: Schema.Int,
  contactsMatchedByIco: Schema.Int,
  invoicesCount: Schema.Int,
  proformasCount: Schema.Int,
  paymentsCount: Schema.Int,
  expensesCount: Schema.Int,
  warnings: Schema.Array(ImportWarningSchema),
});

export const ImportInspectResponse = Schema.Struct({
  detectedFiles: Schema.Array(DetectedFileSchema),
  lossyWarnings: Schema.Array(LossyFormatWarningSchema),
  preview: ImportPreviewSchema,
});

export const ImportExecuteResponse = Schema.Struct({
  outcome: Schema.optionalKey(ImportStatus),
  provider: ImportProviderIdSchema,
  contactsImported: Schema.Int,
  documentsImported: Schema.Int,
  paymentsImported: Schema.Int,
  expensesImported: Schema.Int,
  warnings: Schema.Array(ImportWarningSchema),
});

export class ImportsGroup extends HttpApiGroup.make("imports")
  .add(
    HttpApiEndpoint.post("inspect", "/workspaces/:workspaceId/imports/inspect", {
      params: WorkspaceParams,
      payload: ImportInspectInput,
      success: ImportInspectResponse,
      error: [...CoreErrors, PayloadTooLarge.schema, RateLimited.schema],
    }).annotate(OpenApi.Summary, "Inspect exported files and return a dry-run import preview"),
  )
  .add(
    HttpApiEndpoint.post("prepare", "/workspaces/:workspaceId/imports/prepare", {
      params: WorkspaceParams,
      payload: ImportPrepareInput,
      success: Schema.Struct({ handle: Schema.String }),
      error: [...CoreErrors, PayloadTooLarge.schema, RateLimited.schema],
    }).annotate(OpenApi.Summary, "Reserve an import recovery handle before execution"),
  )
  .add(
    HttpApiEndpoint.post("status", "/workspaces/:workspaceId/imports/status", {
      params: WorkspaceParams,
      payload: Schema.Struct({ reference: Schema.String }),
      success: ImportStatus,
      error: [...CoreErrors, PayloadTooLarge.schema, RateLimited.schema],
    }).annotate(OpenApi.Summary, "Read current import evidence for this workspace and caller"),
  )
  .add(
    HttpApiEndpoint.post("execute", "/workspaces/:workspaceId/imports/execute", {
      params: WorkspaceParams,
      payload: ImportExecuteInput,
      success: ImportExecuteResponse,
      error: [...CoreErrors, PayloadTooLarge.schema, RateLimited.schema],
    }).annotate(OpenApi.Summary, "Execute an idempotent import of exported provider files"),
  )
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Imports") {}
