/**
 * Export-only provider import endpoints (`imports` group): inspect (dry-run preview) and execute.
 */

import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { PayloadTooLarge, RateLimited } from "../edge-errors";
import { NoContent } from "../http";
import { Authentication, EdgeGuard, SessionOnly, WorkspaceMember } from "../security";
import {
  ImportCheckInput,
  ImportCheckResponse,
  ImportReplaceFileInput,
  ImportReplacePreview,
  ImportResolveInput,
  ImportSessionRevisionInput,
  ImportSessionStartInput,
  ImportSessionSummary,
  ImportSessionView,
} from "./importSessions";
import { ImportFilePayload, ImportIncludeSchema, ImportProviderIdSchema } from "./importShared";
import { CoreErrors, WorkspaceParams } from "./shared";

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
  // What an import session takes, including rows it holds for the person to fix.
  plan: Schema.optionalKey(
    Schema.Struct({
      contacts: Schema.Int,
      documents: Schema.Int,
      payments: Schema.Int,
      expenses: Schema.Int,
    }),
  ),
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

const SessionParams = { ...WorkspaceParams, sessionId: Schema.String };
const SessionFileParams = { ...SessionParams, fileId: Schema.String };
const SessionErrors = [...CoreErrors, PayloadTooLarge.schema, RateLimited.schema] as const;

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
  .add(
    HttpApiEndpoint.post("startSession", "/workspaces/:workspaceId/imports/sessions", {
      params: WorkspaceParams,
      payload: ImportSessionStartInput,
      success: ImportSessionView,
      error: SessionErrors,
    })
      .annotate(OpenApi.Summary, "Start a durable import that continues in the background")
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .add(
    HttpApiEndpoint.get("listSessions", "/workspaces/:workspaceId/imports/sessions", {
      params: WorkspaceParams,
      success: Schema.Array(ImportSessionSummary),
      error: SessionErrors,
    })
      .annotate(
        OpenApi.Summary,
        "List this member's open imports and expired ones not yet acknowledged",
      )
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .add(
    HttpApiEndpoint.get("getSession", "/workspaces/:workspaceId/imports/sessions/:sessionId", {
      params: SessionParams,
      success: ImportSessionView,
      error: SessionErrors,
    })
      .annotate(OpenApi.Summary, "Read the progress and open issues of an import")
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .add(
    HttpApiEndpoint.post(
      "checkSession",
      "/workspaces/:workspaceId/imports/sessions/:sessionId/check",
      {
        params: SessionParams,
        payload: ImportCheckInput,
        success: ImportCheckResponse,
        error: SessionErrors,
      },
    )
      .annotate(OpenApi.Summary, "Validate issue resolutions without saving them")
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .add(
    HttpApiEndpoint.post(
      "resolveSession",
      "/workspaces/:workspaceId/imports/sessions/:sessionId/resolve",
      {
        params: SessionParams,
        payload: ImportResolveInput,
        success: ImportSessionView,
        error: SessionErrors,
      },
    )
      .annotate(OpenApi.Summary, "Resolve import issues and continue the import")
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .add(
    HttpApiEndpoint.post(
      "previewSessionFile",
      "/workspaces/:workspaceId/imports/sessions/:sessionId/files/:fileId/preview",
      {
        params: SessionFileParams,
        payload: ImportReplaceFileInput,
        success: ImportReplacePreview,
        error: SessionErrors,
      },
    )
      .annotate(OpenApi.Summary, "Preview a replacement for one import file")
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .add(
    HttpApiEndpoint.post(
      "replaceSessionFile",
      "/workspaces/:workspaceId/imports/sessions/:sessionId/files/:fileId/replace",
      {
        params: SessionFileParams,
        payload: ImportReplaceFileInput,
        success: ImportSessionView,
        error: SessionErrors,
      },
    )
      .annotate(OpenApi.Summary, "Replace one import file and import its new items")
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .add(
    HttpApiEndpoint.post(
      "abandonSession",
      "/workspaces/:workspaceId/imports/sessions/:sessionId/abandon",
      {
        params: SessionParams,
        payload: ImportSessionRevisionInput,
        success: ImportSessionView,
        error: SessionErrors,
      },
    )
      .annotate(OpenApi.Summary, "Close an import and keep the records it added")
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .add(
    HttpApiEndpoint.post(
      "acknowledgeSession",
      "/workspaces/:workspaceId/imports/sessions/:sessionId/acknowledge",
      {
        params: SessionParams,
        success: NoContent,
        error: SessionErrors,
      },
    )
      .annotate(OpenApi.Summary, "Hide a closed import from the import list")
      .middleware(WorkspaceMember)
      .middleware(SessionOnly),
  )
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Imports") {}
