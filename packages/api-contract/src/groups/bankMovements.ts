/**
 * Bank Mail Feed & Bank Movements HTTP API group (ADR-0015).
 */

import {
  BankAccountId,
  BankMailFeedView,
  BankMailInboundLogView,
  BankMovementAllocationInput,
  BankMovementDirection,
  BankMovementId,
  BankMovementStatus,
  BankMovementSummary,
  BankMovementView,
  Conflict,
  Invalid,
  NotFound,
  Page,
  Unavailable,
  UpdateBankMailFeedInput,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { RevisionedEdgeErrors } from "../edge-errors";
import {
  IdempotencyHeaders,
  IfMatchHeaders,
  NotModified,
  PageQueryFields,
  Revisioned,
} from "../http";
import { Authentication, EdgeGuard, SessionOnly, WorkspaceMember } from "../security";
import { CoreErrors, WorkspaceParams } from "./shared";

const FeedParams = { ...WorkspaceParams, bankAccountId: BankAccountId };
const MovementParams = { ...WorkspaceParams, movementId: BankMovementId };

export const AllocateBankMovementPayload = Schema.Struct({
  allocations: Schema.NonEmptyArray(BankMovementAllocationInput),
});
export type AllocateBankMovementPayload = typeof AllocateBankMovementPayload.Type;

export const IgnoreBankMovementPayload = Schema.Struct({
  reason: Schema.optional(Schema.String),
});
export type IgnoreBankMovementPayload = typeof IgnoreBankMovementPayload.Type;

export class BankMovementsGroup extends HttpApiGroup.make("bankMovements")
  .add(
    HttpApiEndpoint.get("listFeeds", "/bank-mail/feeds", {
      params: WorkspaceParams,
      success: Schema.Array(BankMailFeedView),
      error: [Unavailable.schema],
    })
      .middleware(WorkspaceMember)
      .middleware(SessionOnly)
      .annotate(OpenApi.Summary, "List Bank Mail Feeds for workspace bank accounts"),
  )
  .add(
    HttpApiEndpoint.get("getFeed", "/bank-mail/feeds/:bankAccountId", {
      params: FeedParams,
      success: BankMailFeedView,
      error: [NotFound.schema, Unavailable.schema],
    })
      .middleware(WorkspaceMember)
      .middleware(SessionOnly)
      .annotate(OpenApi.Summary, "Get Bank Mail Feed configuration for a bank account"),
  )
  .add(
    HttpApiEndpoint.patch("updateFeed", "/bank-mail/feeds/:bankAccountId", {
      params: FeedParams,
      payload: UpdateBankMailFeedInput,
      success: BankMailFeedView,
      error: [NotFound.schema, Invalid.schema, Conflict.schema, Unavailable.schema],
    })
      .middleware(WorkspaceMember)
      .middleware(SessionOnly)
      .annotate(OpenApi.Summary, "Update Bank Mail Feed settings for a bank account"),
  )
  .add(
    HttpApiEndpoint.post("rotateFeed", "/bank-mail/feeds/:bankAccountId/rotate", {
      params: FeedParams,
      success: BankMailFeedView,
      error: [NotFound.schema, Invalid.schema, Conflict.schema, Unavailable.schema],
    })
      .middleware(WorkspaceMember)
      .middleware(SessionOnly)
      .annotate(OpenApi.Summary, "Rotate the secret Bank Mail Feed receiving address"),
  )
  .add(
    HttpApiEndpoint.get("listInboundLogs", "/bank-mail/feeds/:bankAccountId/logs", {
      params: FeedParams,
      query: PageQueryFields,
      success: Page(BankMailInboundLogView),
      error: [NotFound.schema, Invalid.schema, Unavailable.schema],
    })
      .middleware(WorkspaceMember)
      .middleware(SessionOnly)
      .annotate(OpenApi.Summary, "List 14-day inbound bank-mail diagnostic logs"),
  )
  .add(
    HttpApiEndpoint.get("list", "/bank-movements", {
      params: WorkspaceParams,
      query: {
        status: Schema.optional(BankMovementStatus),
        direction: Schema.optional(BankMovementDirection),
        bankAccountId: Schema.optional(BankAccountId),
        search: Schema.optional(Schema.String),
        ...PageQueryFields,
      },
      success: Page(BankMovementSummary),
      error: [Invalid.schema, Unavailable.schema, NotModified.schema],
    })
      .middleware(WorkspaceMember)
      .annotate(OpenApi.Summary, "List Bank Movements"),
  )
  .add(
    HttpApiEndpoint.get("get", "/bank-movements/:movementId", {
      params: MovementParams,
      success: BankMovementView,
      error: [NotFound.schema, Unavailable.schema],
    })
      .middleware(WorkspaceMember)
      .annotate(OpenApi.Summary, "Get a Bank Movement with linked payments and match candidates")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.post("allocate", "/bank-movements/:movementId/allocate", {
      params: MovementParams,
      headers: { ...IdempotencyHeaders.fields, ...IfMatchHeaders.fields },
      payload: AllocateBankMovementPayload,
      success: BankMovementView,
      error: [...CoreErrors, ...RevisionedEdgeErrors],
    })
      .middleware(WorkspaceMember)
      .annotate(OpenApi.Summary, "Allocate a Bank Movement to one or more documents or expenses")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.post("ignore", "/bank-movements/:movementId/ignore", {
      params: MovementParams,
      headers: IfMatchHeaders,
      payload: IgnoreBankMovementPayload,
      success: BankMovementView,
      error: [
        NotFound.schema,
        Invalid.schema,
        Conflict.schema,
        Unavailable.schema,
        ...RevisionedEdgeErrors,
      ],
    })
      .middleware(WorkspaceMember)
      .annotate(OpenApi.Summary, "Ignore an unallocated Bank Movement")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.post("ignoreRemainder", "/bank-movements/:movementId/ignore-remainder", {
      params: MovementParams,
      headers: IfMatchHeaders,
      payload: IgnoreBankMovementPayload,
      success: BankMovementView,
      error: [
        NotFound.schema,
        Invalid.schema,
        Conflict.schema,
        Unavailable.schema,
        ...RevisionedEdgeErrors,
      ],
    })
      .middleware(WorkspaceMember)
      .annotate(OpenApi.Summary, "Ignore the unallocated remainder of a partially matched movement")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.post("reopen", "/bank-movements/:movementId/reopen", {
      params: MovementParams,
      headers: IfMatchHeaders,
      success: BankMovementView,
      error: [
        NotFound.schema,
        Invalid.schema,
        Conflict.schema,
        Unavailable.schema,
        ...RevisionedEdgeErrors,
      ],
    })
      .middleware(WorkspaceMember)
      .annotate(OpenApi.Summary, "Reopen an ignored or remainder-closed Bank Movement for review")
      .annotate(Revisioned, true),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(EdgeGuard)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Bank Movements") {}
