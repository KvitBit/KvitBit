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

export const ImportExecuteInput = Schema.Struct({
  provider: ImportProviderIdSchema,
  files: Schema.NonEmptyArray(ImportFilePayload),
  include: Schema.optionalKey(ImportIncludeSchema),
});

export const DetectedFileSchema = Schema.Struct({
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

export const LossyFormatWarningSchema = Schema.Struct({
  fileName: Schema.String,
  format: DetectedFileSchema.fields.format,
  title: Schema.String,
  summary: Schema.String,
  missing: Schema.Array(Schema.String),
  recommendation: Schema.String,
});

export const ImportWarningSchema = Schema.Struct({
  entity: Schema.Literals(["contact", "document", "expense", "payment", "file"]),
  externalId: Schema.String,
  documentNumber: Schema.optional(Schema.String),
  contactName: Schema.optional(Schema.String),
  date: Schema.optional(Schema.String),
  total: Schema.optional(Schema.String),
  code: Schema.String,
  message: Schema.String,
});

export const ImportPreviewSchema = Schema.Struct({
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
