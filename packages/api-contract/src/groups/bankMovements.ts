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
  Page,
  UpdateBankMailFeedInput,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { RevisionedEdgeErrors } from "../edge-errors";
import {
  ConflictHttpError,
  InvalidHttpError,
  NotFoundHttpError,
  UnavailableHttpError,
} from "../error-envelope";
import {
  IdempotencyHeaders,
  IfMatchHeaders,
  IfNoneMatchHeaders,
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

/** Session-only Bank Mail Feed management endpoints (ADR-0015). */
const BankMailFeedEndpoints = HttpApiGroup.make("bankMovements")
  .add(
    HttpApiEndpoint.get("listFeeds", "/bank-mail/feeds", {
      params: WorkspaceParams,
      success: Schema.Array(BankMailFeedView),
      error: [UnavailableHttpError],
    }).annotate(OpenApi.Summary, "List Bank Mail Feeds for workspace bank accounts"),
    HttpApiEndpoint.get("getFeed", "/bank-mail/feeds/:bankAccountId", {
      params: FeedParams,
      success: BankMailFeedView,
      error: [NotFoundHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Get Bank Mail Feed configuration for a bank account"),
    HttpApiEndpoint.patch("updateFeed", "/bank-mail/feeds/:bankAccountId", {
      params: FeedParams,
      payload: UpdateBankMailFeedInput,
      success: BankMailFeedView,
      error: [NotFoundHttpError, InvalidHttpError, ConflictHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Update Bank Mail Feed settings for a bank account"),
    HttpApiEndpoint.post("rotateFeed", "/bank-mail/feeds/:bankAccountId/rotate", {
      params: FeedParams,
      success: BankMailFeedView,
      error: [NotFoundHttpError, InvalidHttpError, ConflictHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Rotate the secret Bank Mail Feed receiving address"),
    HttpApiEndpoint.get("listInboundLogs", "/bank-mail/feeds/:bankAccountId/logs", {
      params: FeedParams,
      query: PageQueryFields,
      success: Page(BankMailInboundLogView),
      error: [NotFoundHttpError, InvalidHttpError, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "List 14-day inbound bank-mail diagnostic logs"),
  )
  .middleware(WorkspaceMember)
  .middleware(SessionOnly);

/** API-key and session compatible Bank Movement endpoints. */
const BankMovementEndpoints = HttpApiGroup.make("bankMovements")
  .add(
    HttpApiEndpoint.get("list", "/bank-movements", {
      params: WorkspaceParams,
      headers: IfNoneMatchHeaders,
      query: {
        status: Schema.optional(BankMovementStatus),
        direction: Schema.optional(BankMovementDirection),
        bankAccountId: Schema.optional(BankAccountId),
        search: Schema.optional(Schema.String),
        ...PageQueryFields,
      },
      success: Page(BankMovementSummary),
      error: [InvalidHttpError, UnavailableHttpError, NotModified.schema],
    }).annotate(OpenApi.Summary, "List Bank Movements"),
    HttpApiEndpoint.get("get", "/bank-movements/:movementId", {
      params: MovementParams,
      success: BankMovementView,
      error: [NotFoundHttpError, UnavailableHttpError],
    })
      .annotate(OpenApi.Summary, "Get a Bank Movement with linked payments and match candidates")
      .annotate(Revisioned, true),
    HttpApiEndpoint.post("allocate", "/bank-movements/:movementId/allocate", {
      params: MovementParams,
      headers: { ...IdempotencyHeaders.fields, ...IfMatchHeaders.fields },
      payload: AllocateBankMovementPayload,
      success: BankMovementView,
      error: [...CoreErrors, ...RevisionedEdgeErrors],
    })
      .annotate(OpenApi.Summary, "Allocate a Bank Movement to one or more documents or expenses")
      .annotate(Revisioned, true),
    HttpApiEndpoint.post("ignore", "/bank-movements/:movementId/ignore", {
      params: MovementParams,
      headers: IfMatchHeaders,
      payload: IgnoreBankMovementPayload,
      success: BankMovementView,
      error: [
        NotFoundHttpError,
        InvalidHttpError,
        ConflictHttpError,
        UnavailableHttpError,
        ...RevisionedEdgeErrors,
      ],
    })
      .annotate(OpenApi.Summary, "Ignore an unallocated Bank Movement")
      .annotate(Revisioned, true),
    HttpApiEndpoint.post("ignoreRemainder", "/bank-movements/:movementId/ignore-remainder", {
      params: MovementParams,
      headers: IfMatchHeaders,
      payload: IgnoreBankMovementPayload,
      success: BankMovementView,
      error: [
        NotFoundHttpError,
        InvalidHttpError,
        ConflictHttpError,
        UnavailableHttpError,
        ...RevisionedEdgeErrors,
      ],
    })
      .annotate(OpenApi.Summary, "Ignore the unallocated remainder of a partially matched movement")
      .annotate(Revisioned, true),
    HttpApiEndpoint.post("reopen", "/bank-movements/:movementId/reopen", {
      params: MovementParams,
      headers: IfMatchHeaders,
      success: BankMovementView,
      error: [
        NotFoundHttpError,
        InvalidHttpError,
        ConflictHttpError,
        UnavailableHttpError,
        ...RevisionedEdgeErrors,
      ],
    })
      .annotate(OpenApi.Summary, "Reopen an ignored or remainder-closed Bank Movement for review")
      .annotate(Revisioned, true),
  )
  .middleware(WorkspaceMember);

export class BankMovementsGroup extends BankMailFeedEndpoints.add(
  BankMovementEndpoints.endpoints.list,
  BankMovementEndpoints.endpoints.get,
  BankMovementEndpoints.endpoints.allocate,
  BankMovementEndpoints.endpoints.ignore,
  BankMovementEndpoints.endpoints.ignoreRemainder,
  BankMovementEndpoints.endpoints.reopen,
)
  .prefix("/workspaces/:workspaceId")
  .middleware(EdgeGuard)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Bank Movements") {}
