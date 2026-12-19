/** The Workspace change feed (http-mcp-contracts section 3.5.5, core-ports 4.11). */

import {
  BankAccountView,
  CHANGE_FEED_LIMIT_MAX,
  ChangeFeedPage,
  NumberingSeriesView,
  SyncCollection,
  TaxFilingDefaults,
  TaxProfileView,
  TemplateView,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { BrandingView } from "../edge";
import { ForbiddenHttpError, InvalidHttpError, UnavailableHttpError } from "../error-envelope";
import { IfNoneMatchHeaders, NotModified } from "../http";
import { Authentication, EdgeGuard, WorkspaceMember } from "../security";
import { WorkspaceParams } from "./shared";

/** `?collection=contacts&collection=documents`; absent means every readable collection. */
export const ChangeFeedQueryFields = {
  cursor: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(512)))),
  collection: SyncCollection.pipe(Schema.Array, Schema.optional),
  /** 0 returns only the head cursor, for a client about to fetch full lists. */
  limit: Schema.optional(
    Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: CHANGE_FEED_LIMIT_MAX }))),
  ),
};

export const SyncEvent = Schema.Struct({
  event: Schema.Literals(["change", "heartbeat", "reconnect", "unauthorized", "access_lost"]),
  data: Schema.Literal("{}"),
});

/** A synchronized value can be unchanged, newly available, or removed from the caller's access. */
export const LookupResult = <A extends Schema.Top>(value: A) =>
  Schema.Union([
    Schema.TaggedStruct("Denied", {}),
    Schema.TaggedStruct("Current", {}),
    Schema.TaggedStruct("Fresh", { tag: Schema.String, value }),
  ]);

const SeriesValues = NumberingSeriesView.pipe(Schema.Array);
const BankAccountValues = BankAccountView.pipe(Schema.Array);
const TemplateValues = TemplateView.pipe(Schema.Array);

export const WorkspaceLookups = Schema.Struct({
  workspace: LookupResult(WorkspaceView),
  series: SeriesValues.pipe(LookupResult),
  bankAccounts: BankAccountValues.pipe(LookupResult),
  templates: TemplateValues.pipe(LookupResult),
  branding: LookupResult(BrandingView),
  taxDefaults: LookupResult(TaxFilingDefaults),
  taxProfile: LookupResult(TaxProfileView).pipe(Schema.optional),
});
export type WorkspaceLookups = typeof WorkspaceLookups.Type;

/** Tags are opaque hashes of one authorized response, bounded before hashing/comparison. */
const LookupTag = Schema.String.pipe(Schema.check(Schema.isMaxLength(128)));
export const WorkspaceLookupsQueryFields = {
  workspace: Schema.optional(LookupTag),
  series: Schema.optional(LookupTag),
  bankAccounts: Schema.optional(LookupTag),
  templates: Schema.optional(LookupTag),
  branding: Schema.optional(LookupTag),
  taxDefaults: Schema.optional(LookupTag),
  taxProfile: Schema.optional(LookupTag),
};

export class SyncGroup extends HttpApiGroup.make("sync")
  .add(
    HttpApiEndpoint.get("lookups", "/lookups", {
      params: WorkspaceParams,
      query: WorkspaceLookupsQueryFields,
      success: WorkspaceLookups,
      error: UnavailableHttpError,
    }).annotate(OpenApi.Summary, "Read synchronized Workspace editor lookups"),
    HttpApiEndpoint.get("changes", "/changes", {
      params: WorkspaceParams,
      query: ChangeFeedQueryFields,
      headers: IfNoneMatchHeaders,
      success: ChangeFeedPage,
      error: [InvalidHttpError, ForbiddenHttpError, UnavailableHttpError, NotModified.schema],
    }).annotate(OpenApi.Summary, "Read the Workspace change feed"),
    HttpApiEndpoint.get("subscribeChanges", "/changes/stream", {
      params: WorkspaceParams,
      query: { cursor: ChangeFeedQueryFields.cursor },
      success: HttpApiSchema.StreamSse({
        events: SyncEvent,
        contentType: "text/event-stream; charset=utf-8",
      }),
      error: [InvalidHttpError, ForbiddenHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Subscribe to Workspace change notifications"),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}
