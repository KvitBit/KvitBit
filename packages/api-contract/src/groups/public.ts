/** Public groups, no credential (http-mcp-contracts section 3.5.1). */

import {
  InvitationPeek,
  InvitationToken,
  Locale,
  SharedDocumentView,
  ShareToken,
  WorkspaceSummary,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { AltchaChallenge, BotScope } from "../altcha";
import { ConfigView } from "../edge";
import { RateLimited, Unauthorized } from "../edge-errors";
import {
  ConflictHttpError,
  ForbiddenHttpError,
  NotFoundHttpError,
  UnavailableHttpError,
} from "../error-envelope";
import { ImageBytes, PdfBytes } from "../http";
import { Authentication, EdgeGuard, SessionOnly, ShareLinkVisitor } from "../security";

export class ConfigGroup extends HttpApiGroup.make("config").add(
  HttpApiEndpoint.get("getConfig", "/config", { success: ConfigView })
    .annotate(OpenApi.Summary, "Get public install configuration")
    .annotate(
      OpenApi.Description,
      "Shares the public-metadata quota with the OpenAPI document. When exhausted, the edge returns HTTP 429 (RateLimited) with RateLimit, RateLimit-Policy and Retry-After in seconds.",
    ),
) {}

export class BotProtectionGroup extends HttpApiGroup.make("botProtection").add(
  HttpApiEndpoint.get("issueChallenge", "/bot-protection/challenges/:scope", {
    params: { scope: BotScope },
    success: [AltchaChallenge, HttpApiSchema.NoContent], // 204 when the install runs Noop
    error: [RateLimited.schema, UnavailableHttpError],
  }).annotate(OpenApi.Summary, "Issue a bot-protection challenge"),
) {}

const ShareParams = { token: ShareToken };

export class PublicShareGroup extends HttpApiGroup.make("publicShare")
  .add(
    HttpApiEndpoint.get("open", "/", {
      params: ShareParams,
      success: SharedDocumentView,
      error: [NotFoundHttpError, UnavailableHttpError, ForbiddenHttpError, RateLimited.schema],
    }).annotate(OpenApi.Summary, "Open a shared document"),
  )
  .add(
    HttpApiEndpoint.get("pdf", "/pdf", {
      params: ShareParams,
      query: { language: Schema.optional(Locale) },
      success: PdfBytes,
      error: [NotFoundHttpError, UnavailableHttpError, ForbiddenHttpError, RateLimited.schema],
    }).annotate(OpenApi.Summary, "Download a shared document's PDF"),
  )
  .add(
    HttpApiEndpoint.get("logo", "/logo", {
      params: ShareParams,
      success: ImageBytes,
      error: [NotFoundHttpError, UnavailableHttpError, ForbiddenHttpError],
    }).annotate(OpenApi.Summary, "Get a shared document's logo"),
  )
  .prefix("/share/:token")
  .middleware(ShareLinkVisitor) {}

const InvitationParams = { token: InvitationToken };

export class InvitationsGroup extends HttpApiGroup.make("invitations")
  .add(
    HttpApiEndpoint.get("peek", "/invitations/:token", {
      params: InvitationParams,
      success: InvitationPeek,
      error: [NotFoundHttpError, RateLimited.schema, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Preview an invitation"),
  )
  .add(
    HttpApiEndpoint.post("accept", "/invitations/:token/accept", {
      params: InvitationParams,
      success: WorkspaceSummary,
      error: [
        Unauthorized.schema,
        NotFoundHttpError,
        ConflictHttpError,
        UnavailableHttpError,
        ForbiddenHttpError,
      ],
    })
      .annotate(OpenApi.Summary, "Accept an invitation")
      .middleware(SessionOnly)
      .middleware(EdgeGuard)
      .middleware(Authentication),
  ) {}
