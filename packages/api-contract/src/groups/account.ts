/** Account groups (http-mcp-contracts section 3.5.2). */

import {
  NewWorkspace,
  ProvisionWorkspaceInput,
  RegistryResult,
  WorkspaceSummary,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { ConsentDecision, ConsentResult, ConsentView } from "../edge";
import { RateLimited, RevisionedEdgeErrors } from "../edge-errors";
import {
  ConflictHttpError,
  ForbiddenHttpError,
  InvalidHttpError,
  NotFoundHttpError,
  UnavailableHttpError,
} from "../error-envelope";
import {
  Created,
  EndpointBodyLimit,
  EndpointRateLimit,
  IdempotencyHeaders,
  IfMatchHeaders,
  Revisioned,
} from "../http";
import { Authentication, EdgeGuard, SessionOnly } from "../security";
import {
  AccountPreferences,
  AccountPreferencesPatch,
  ResolvedTheme,
  ThemeResolveRequest,
} from "../theme";

export class MeGroup extends HttpApiGroup.make("me")
  .add(
    HttpApiEndpoint.get("getPreferences", "/me/preferences", {
      success: AccountPreferences,
    })
      .annotate(OpenApi.Summary, "Get account preferences")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.patch("updatePreferences", "/me/preferences", {
      headers: IfMatchHeaders,
      payload: AccountPreferencesPatch,
      success: AccountPreferences,
      error: [InvalidHttpError, ...RevisionedEdgeErrors],
    })
      .annotate(OpenApi.Summary, "Update account preferences")
      .annotate(Revisioned, true)
      .annotate(EndpointBodyLimit, "theme"),
  )
  .middleware(SessionOnly)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

export class MyWorkspacesGroup extends HttpApiGroup.make("myWorkspaces")
  .add(
    HttpApiEndpoint.get("listMine", "/workspaces", {
      success: Schema.Array(WorkspaceSummary),
      error: [UnavailableHttpError, ForbiddenHttpError],
    }).annotate(OpenApi.Summary, "List my workspaces"),
  )
  .add(
    HttpApiEndpoint.post("create", "/workspaces", {
      headers: IdempotencyHeaders,
      payload: NewWorkspace,
      success: Created(WorkspaceView),
      error: [InvalidHttpError, UnavailableHttpError, ForbiddenHttpError, ConflictHttpError],
    })
      .annotate(OpenApi.Summary, "Create a workspace")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.post("provision", "/workspaces/provision", {
      headers: IdempotencyHeaders,
      payload: ProvisionWorkspaceInput,
      success: Created(WorkspaceView),
      error: [InvalidHttpError, UnavailableHttpError, ForbiddenHttpError, ConflictHttpError],
    })
      .annotate(OpenApi.Summary, "Provision a workspace atomically")
      .annotate(Revisioned, true),
  )
  .middleware(SessionOnly)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

const ConsentParams = { consentId: Schema.NonEmptyString };

export class OAuthConsentGroup extends HttpApiGroup.make("oauthConsent")
  .add(
    HttpApiEndpoint.get("getConsent", "/oauth/consents/:consentId", {
      params: ConsentParams,
      success: ConsentView,
      error: [NotFoundHttpError, UnavailableHttpError, ForbiddenHttpError],
    }).annotate(OpenApi.Summary, "Get an OAuth consent request"),
  )
  .add(
    HttpApiEndpoint.post("decide", "/oauth/consents/:consentId", {
      params: ConsentParams,
      payload: ConsentDecision,
      success: ConsentResult,
      error: [NotFoundHttpError, InvalidHttpError, UnavailableHttpError, ForbiddenHttpError],
    }).annotate(OpenApi.Summary, "Approve or deny an OAuth consent request"),
  )
  .middleware(SessionOnly)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

/** Pure lookup: any session or API Key (no SessionOnly). */
export class RegistryGroup extends HttpApiGroup.make("registry")
  .add(
    HttpApiEndpoint.get("lookupCompany", "/registry/companies/:ico", {
      params: { ico: Schema.NonEmptyString }, // checksum is core's (Invalid{ico.checksum})
      success: RegistryResult,
      error: [
        InvalidHttpError,
        NotFoundHttpError,
        UnavailableHttpError,
        RateLimited.schema,
        ForbiddenHttpError,
      ],
    })
      .annotate(OpenApi.Summary, "Look up a company by IČO")
      .annotate(EndpointRateLimit, "registry"),
  )
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

/** Pure lookup: any session or API Key (no SessionOnly). */
export class ThemesGroup extends HttpApiGroup.make("themes")
  .add(
    HttpApiEndpoint.post("resolve", "/themes/resolve", {
      payload: ThemeResolveRequest,
      success: ResolvedTheme,
      error: [InvalidHttpError, RateLimited.schema],
    })
      .annotate(OpenApi.Summary, "Resolve a theme")
      .annotate(EndpointRateLimit, "themeResolve")
      .annotate(EndpointBodyLimit, "theme"),
  )
  .middleware(EdgeGuard)
  .middleware(Authentication) {}
