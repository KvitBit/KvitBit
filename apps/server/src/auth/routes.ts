/**
 * Better Auth HTTP routes (`/api/auth/*`) and RFC 8414 OAuth 2.1 authorization server metadata
 * (`/.well-known/oauth-authorization-server` and `/.well-known/oauth-authorization-server/api/auth`,
 * per http-mcp-contracts section 1 & 6.2 and board agreement #889).
 */

import { AUTH_CLIENT_IP_HEADER } from "@kvitbit/adapters/auth";
import type { OAuthProviderId } from "@kvitbit/api-contract";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpConfig } from "../http/config";
import { JSON_BODY_MAX_BYTES } from "../http/edge/middleware";
import { ORIGIN_SECRET_HEADER } from "../http/edge/originSecret";
import { RateLimiter } from "../http/edge/RateLimiter";
import { clientIp } from "../http/edge/request";
import {
  canSubmitFeedback,
  type FeedbackConfig,
  FeedbackSessionUser,
  feedbackSessionCookie,
} from "../http/feedback/access";
import { AuthServer } from "./AuthServer";
import { fromAuthPromise, withDrizzleSqlContext } from "./drizzleBridge";
import { makeOAuthMobileHandler } from "./googleMobile";

const bodyTooLarge = { BodyTooLarge: true };
const METHODS_WITHOUT_BODY = new Set(["GET", "HEAD"]);

const isString = Schema.is(Schema.String);
const isOAuthMobilePath = (path: string) =>
  Str.startsWith("/api/auth/google-mobile/")(path) ||
  Str.startsWith("/api/auth/oauth-mobile/")(path);
const isOAuthCallback = (request: Request, path: string, enabled: ReadonlySet<OAuthProviderId>) => {
  if (request.method !== "GET") return false;
  if (path === "/api/auth/callback/google") return enabled.has("google");
  if (path === "/api/auth/callback/github") return enabled.has("github");
  if (path === "/api/auth/callback/gitlab") return enabled.has("gitlab");
  if (path === "/api/auth/callback/chatgpt") return enabled.has("chatgpt");
  return false;
};
const mobileOAuthRate = { max: 30, windowSeconds: 60 };

const toWebRequest = Effect.fn("toAuthWebRequest")(function* (
  request: HttpServerRequest.HttpServerRequest,
  url: string,
  ip: string,
) {
  const headers = new Headers();
  for (const [name, value] of EffectRecord.toEntries(request.headers)) {
    if (isString(value)) headers.set(name, value);
  }
  headers.delete(ORIGIN_SECRET_HEADER);
  if (ip === "unknown") headers.delete(AUTH_CLIENT_IP_HEADER);
  else headers.set(AUTH_CLIENT_IP_HEADER, ip);
  if (METHODS_WITHOUT_BODY.has(Str.toUpperCase(request.method))) {
    return new Request(url, { method: request.method, headers });
  }
  const body = yield* request.arrayBuffer.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_BODY_MAX_BYTES)),
  );
  return new Request(url, {
    method: request.method,
    headers,
    body: body.byteLength > 0 ? body : undefined,
  });
});

const oversized = HttpServerResponse.jsonUnsafe(
  { _tag: "PayloadTooLarge", limitBytes: JSON_BODY_MAX_BYTES },
  { status: 413 },
);

const isSessionResponse = Schema.is(
  Schema.Struct({
    session: Schema.Record(Schema.String, Schema.Unknown),
    user: FeedbackSessionUser,
  }),
);

export const fromWebResponse = Effect.fn("fromAuthWebResponse")(function* (
  response: Response,
  sessionRequest?: {
    readonly hasCookie: boolean;
    readonly feedback: FeedbackConfig | undefined;
    readonly sql: SqlClient.SqlClient;
  },
) {
  if (sessionRequest !== undefined && response.ok) {
    const body = yield* fromAuthPromise(() => response.clone().text()).pipe(Effect.orDie);
    const session = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(body).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (isSessionResponse(session)) {
      const feedbackEnabled =
        sessionRequest.hasCookie &&
        (yield* canSubmitFeedback(sessionRequest.sql, sessionRequest.feedback, session.user));
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      headers.set("cache-control", "no-store");
      return HttpServerResponse.fromWeb(
        Response.json({ ...session, feedbackEnabled }, { status: response.status, headers }),
      );
    }
  }
  return HttpServerResponse.fromWeb(response);
});

/** Registers `/api/auth/*` and both RFC 8414 metadata paths on `HttpRouter`. */
export const AuthRoutesLive = HttpRouter.use(
  Effect.fn("registerAuthRoutes")(function* (router: HttpRouter.HttpRouter) {
    const auth = yield* AuthServer;
    const config = yield* HttpConfig;
    const sql = yield* SqlClient.SqlClient;
    const limiter = yield* RateLimiter;
    const dispatch = makeAuthDispatch(auth, config, sql, limiter);

    const handleAuth = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (Number(request.headers["content-length"]) > JSON_BODY_MAX_BYTES) return oversized;

      const url = new URL(request.url, config.appOrigin);
      const ip = clientIp(request, config);
      const webReq = yield* toWebRequest(request, url.toString(), ip).pipe(Effect.result);
      if (webReq._tag === "Failure") {
        const reason = webReq.failure.reason;
        return reason._tag === "RequestParseError" &&
          reason.reason !== undefined &&
          reason.reason in bodyTooLarge
          ? oversized
          : HttpServerResponse.empty({ status: 400 });
      }
      const webRes = yield* dispatch(webReq.success, url.pathname, ip);
      return yield* fromWebResponse(
        webRes,
        request.method === "GET" && url.pathname === "/api/auth/get-session"
          ? {
              hasCookie: feedbackSessionCookie(request) !== undefined,
              feedback: config.feedback,
              sql,
            }
          : undefined,
      );
    });

    const handleWellKnown = Effect.gen(function* () {
      const webReq = new Request(
        `${config.appOrigin}/api/auth/.well-known/oauth-authorization-server`,
        { method: "GET" },
      );
      const webRes = yield* withDrizzleSqlContext(() => auth.handler(webReq)).pipe(Effect.orDie);
      return yield* fromWebResponse(webRes);
    });

    yield* router.add("*", "/api/auth/*", handleAuth);
    yield* router.add("GET", "/.well-known/oauth-authorization-server", handleWellKnown);
    yield* router.add("GET", "/.well-known/oauth-authorization-server/api/auth", handleWellKnown);
  }),
);

function enabledMobileProviders(config: HttpConfig["Service"]): ReadonlySet<OAuthProviderId> {
  const providers = new Set<OAuthProviderId>();
  if (config.googleOAuth !== undefined) providers.add("google");
  if (config.githubOAuth !== undefined) providers.add("github");
  if (config.gitlabOAuth !== undefined) providers.add("gitlab");
  if (config.chatgptOAuth !== undefined) providers.add("chatgpt");
  return providers;
}

function makeAuthDispatch(
  auth: AuthServer["Service"],
  config: HttpConfig["Service"],
  sql: SqlClient.SqlClient,
  limiter: RateLimiter["Service"],
) {
  const betterAuth = (request: Request) =>
    withDrizzleSqlContext(() => auth.handler(request)).pipe(Effect.orDie);
  const enabledProviders = enabledMobileProviders(config);
  if (enabledProviders.size === 0) {
    return (request: Request, _path: string, _ip: string) => betterAuth(request);
  }

  const oauthMobile = makeOAuthMobileHandler({
    auth,
    sql,
    origin: config.appOrigin,
    enabledProviders,
  });
  return Effect.fn("dispatchOAuthMobile")(function* (request: Request, path: string, ip: string) {
    if (isOAuthMobilePath(path)) {
      const rate = yield* limiter.consume(`oauth-mobile:${ip}`, mobileOAuthRate);
      if (!rate.allowed)
        return new Response(null, {
          status: 429,
          headers: { "retry-after": String(rate.retryAfterSeconds) },
        });
      return yield* oauthMobile(request);
    }
    if (isOAuthCallback(request, path, enabledProviders)) return yield* oauthMobile(request);
    return yield* betterAuth(request);
  });
}
