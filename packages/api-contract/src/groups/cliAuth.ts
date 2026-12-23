/** CLI sign-in endpoints: secret-URL approval flow and API-key identity lookup. */
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import {
  CliAuthDecideResponse,
  CliAuthDecision,
  CliAuthPollRequest,
  CliAuthPollResponse,
  CliAuthSessionView,
  CliAuthStartRequest,
  CliAuthStartResponse,
  CliAuthWhoamiResponse,
} from "../cliAuth";
import { RateLimited, Unauthorized } from "../edge-errors";
import {
  ForbiddenHttpError,
  InvalidHttpError,
  NotFoundHttpError,
  UnavailableHttpError,
} from "../error-envelope";
import { NoContent } from "../http";
import { Authentication, EdgeGuard, SessionOnly } from "../security";

const TokenParams = { token: Schema.NonEmptyString };

export class CliAuthGroup extends HttpApiGroup.make("cliAuth")
  .add(
    HttpApiEndpoint.post("start", "/cli-auth/start", {
      payload: CliAuthStartRequest,
      success: CliAuthStartResponse,
      error: [InvalidHttpError, RateLimited.schema, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Start a CLI browser sign-in session"),
  )
  .add(
    HttpApiEndpoint.post("poll", "/cli-auth/poll", {
      payload: CliAuthPollRequest,
      success: CliAuthPollResponse,
      error: [RateLimited.schema, UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Poll a CLI browser sign-in session"),
  )
  .add(
    HttpApiEndpoint.get("getSession", "/cli-auth/sessions/:token", {
      params: TokenParams,
      success: CliAuthSessionView,
      error: [Unauthorized.schema, NotFoundHttpError, UnavailableHttpError, ForbiddenHttpError],
    })
      .annotate(OpenApi.Summary, "Inspect a pending CLI sign-in session")
      .middleware(SessionOnly)
      .middleware(EdgeGuard)
      .middleware(Authentication),
  )
  .add(
    HttpApiEndpoint.post("decide", "/cli-auth/sessions/:token", {
      params: TokenParams,
      payload: CliAuthDecision,
      success: CliAuthDecideResponse,
      error: [
        Unauthorized.schema,
        NotFoundHttpError,
        InvalidHttpError,
        UnavailableHttpError,
        ForbiddenHttpError,
      ],
    })
      .annotate(OpenApi.Summary, "Approve or deny a pending CLI sign-in session")
      .middleware(SessionOnly)
      .middleware(EdgeGuard)
      .middleware(Authentication),
  )
  .add(
    HttpApiEndpoint.get("whoami", "/cli-auth/whoami", {
      success: CliAuthWhoamiResponse,
      error: [Unauthorized.schema, NotFoundHttpError, UnavailableHttpError, ForbiddenHttpError],
    })
      .annotate(OpenApi.Summary, "Identify the workspace bound to the current API key")
      .middleware(EdgeGuard)
      .middleware(Authentication),
  )
  .add(
    HttpApiEndpoint.post("revoke", "/cli-auth/revoke", {
      success: NoContent,
      error: [Unauthorized.schema, NotFoundHttpError, UnavailableHttpError, ForbiddenHttpError],
    })
      .annotate(OpenApi.Summary, "Revoke the API key used for the current request")
      .middleware(EdgeGuard)
      .middleware(Authentication),
  ) {}
