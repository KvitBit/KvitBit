/** The Workspace change feed (http-mcp-contracts section 3.5.5, core-ports 4.11). */

import {
  CHANGE_FEED_LIMIT_MAX,
  ChangeFeedPage,
  Forbidden,
  Invalid,
  SyncCollection,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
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

export class SyncGroup extends HttpApiGroup.make("sync")
  .add(
    HttpApiEndpoint.get("changes", "/changes", {
      params: WorkspaceParams,
      query: ChangeFeedQueryFields,
      headers: IfNoneMatchHeaders,
      success: ChangeFeedPage,
      error: [Invalid.schema, Forbidden.schema, Unavailable.schema, NotModified.schema],
    }).annotate(OpenApi.Summary, "Read the Workspace change feed"),
    HttpApiEndpoint.get("subscribeChanges", "/changes/stream", {
      params: WorkspaceParams,
      query: { cursor: ChangeFeedQueryFields.cursor },
      success: HttpApiSchema.StreamSse({
        events: SyncEvent,
        contentType: "text/event-stream; charset=utf-8",
      }),
      error: [Invalid.schema, Forbidden.schema, Unavailable.schema],
    }).annotate(OpenApi.Summary, "Subscribe to Workspace change notifications"),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}
