/**
 * Better Auth HTTP routes (`/api/auth/*`) and RFC 8414 OAuth 2.1 authorization server metadata
 * (`/.well-known/oauth-authorization-server` and `/.well-known/oauth-authorization-server/api/auth`,
 * per http-mcp-contracts section 1 & 6.2 and board agreement #889).
 */

import {
  AUTH_CLIENT_IP_HEADER,
  type Auth,
  OAUTH_CONSENT_DISABLED_PATHS,
} from "@kvitbit/adapters/auth";
import { makeApiErrorBody, type OAuthProviderId } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FindMyWay from "effect/http/FindMyWay";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { isJsonMediaType, isOAuthProtocolPath } from "../http/apiPaths";
import { HttpConfig } from "../http/config";
import { preserveOAuthError } from "../http/edge/apiErrors";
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
const leadingSlashes = Str.replace(/^\/+/, "/");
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
  makeApiErrorBody(413, { _tag: "PayloadTooLarge", limitBytes: JSON_BODY_MAX_BYTES }),
  { status: 413 },
);

const isSessionResponse = Schema.is(
  Schema.Struct({
    session: Schema.Record(Schema.String, Schema.Unknown),
    user: FeedbackSessionUser,
  }),
);

const isSharedDeviceSession = Schema.is(Schema.Struct({ sharedDevice: Schema.Literal(true) }));

const isJsonObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

const adaptBetterAuthError = Effect.fnUntraced(function* (response: Response) {
  if (
    response.status < 400 ||
    response.status >= 600 ||
    response.status === 500 ||
    !isJsonMediaType(response.headers.get("content-type"))
  ) {
    return response;
  }
  const text = yield* fromAuthPromise(() => response.text()).pipe(Effect.orElseSucceed(() => ""));
  const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(text).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const fields = isJsonObject(decoded) ? decoded : {};
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return Response.json(makeApiErrorBody(response.status, fields), {
    status: response.status,
    headers,
  });
});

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
        Response.json(
          { ...session, feedbackEnabled, sharedDevice: isSharedDeviceSession(session.session) },
          { status: response.status, headers },
        ),
      );
    }
  }
  return HttpServerResponse.fromWeb(response);
});

const authMethods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

const authRoutes = (auth: Auth, enabled: ReadonlySet<OAuthProviderId>) => {
  const routes = FindMyWay.make<true>(FindMyWay.strictConfig);
  const endpointSchema = Schema.Struct({
    path: Schema.String,
    options: Schema.Struct({
      method: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
      metadata: Schema.optional(Schema.Struct({ SERVER_ONLY: Schema.optional(Schema.Boolean) })),
    }),
  });
  const isEndpoint = Schema.is(endpointSchema);
  const disabled = new Set<string>(OAUTH_CONSENT_DISABLED_PATHS);
  for (const endpoint of EffectRecord.values(auth.api)) {
    const metadata = { path: endpoint.path, options: endpoint.options };
    if (
      !isEndpoint(metadata) ||
      metadata.options.metadata?.SERVER_ONLY === true ||
      disabled.has(metadata.path)
    )
      continue;
    // This server does not enable Better Auth’s deferred session refresh.
    const method = metadata.path === "/get-session" ? "GET" : metadata.options.method;
    routes.on(method, `/api/auth${metadata.path}`, true);
  }
  if (enabled.size > 0) {
    for (const prefix of ["/api/auth/google-mobile", "/api/auth/oauth-mobile"] as const) {
      routes.on("GET", `${prefix}/start`, true);
      routes.on("POST", `${prefix}/prepare`, true);
      routes.on("POST", `${prefix}/exchange`, true);
    }
  }

  return routes;
};

const discardWebBody = Effect.fnUntraced(function* (response: Response) {
  const body = response.body;
  if (body !== null) yield* fromAuthPromise(() => body.cancel()).pipe(Effect.ignore);
});

const withMethodFallback = Effect.fnUntraced(function* (
  routes: FindMyWay.Router<true>,
  response: Response,
  method: string,
  path: string,
) {
  if (response.status !== 405 && response.status !== 404) return response;
  const match = routes.find(method, path);
  if (match !== undefined) return response;
  const allowed = Arr.filter(authMethods, (candidate) => Boolean(routes.find(candidate, path)));
  if (allowed.length === 0) return response;
  const headers = new Headers(response.headers);
  headers.set("allow", Arr.join(allowed, ", "));
  if (response.status === 405) return new Response(response.body, { status: 405, headers });
  headers.delete("content-length");
  yield* discardWebBody(response);
  return new Response(null, { status: 405, headers });
});

const discardReplacedAuthBody = Effect.fnUntraced(function* (response: Response, path: string) {
  if (response.status < 400 || response.body === null) return response;
  const isJson = isJsonMediaType(response.headers.get("content-type"));
  if (isOAuthProtocolPath(path) && response.headers.has("www-authenticate")) return response;
  if (isJson && (response.status !== 500 || isOAuthProtocolPath(path))) return response;
  yield* discardWebBody(response);
  return new Response(null, { status: response.status, headers: response.headers });
});

const shouldPreserveOAuth = (response: Response, path: string) =>
  isOAuthProtocolPath(path) &&
  response.status !== 405 &&
  response.status !== 429 &&
  (isJsonMediaType(response.headers.get("content-type")) ||
    response.headers.has("www-authenticate"));

/** Registers `/api/auth/*` and both RFC 8414 metadata paths on `HttpRouter`. */
export const AuthRoutesLive = HttpRouter.use(
  Effect.fn("registerAuthRoutes")(function* (router: HttpRouter.HttpRouter) {
    const auth = yield* AuthServer;
    const config = yield* HttpConfig;
    const sql = yield* SqlClient.SqlClient;
    const limiter = yield* RateLimiter;
    const handleAuth = makeAuthHandler(auth, config, sql, limiter);
    const handleWellKnown = makeWellKnownHandler(auth, config);

    yield* router.add("*", "/api/auth/*", handleAuth);
    yield* router.add("GET", "/.well-known/oauth-authorization-server", handleWellKnown);
    yield* router.add("GET", "/.well-known/oauth-authorization-server/api/auth", handleWellKnown);
  }),
);

function makeAuthHandler(
  auth: AuthServer["Service"],
  config: HttpConfig["Service"],
  sql: SqlClient.SqlClient,
  limiter: RateLimiter["Service"],
) {
  const dispatch = makeAuthDispatch(auth, config, sql, limiter);
  const routeIndex = authRoutes(auth, enabledMobileProviders(config));

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (Number(request.headers["content-length"]) > JSON_BODY_MAX_BYTES) return oversized;

    const url = new URL(leadingSlashes(request.url), config.appOrigin);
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
    const withAllow = yield* withMethodFallback(routeIndex, webRes, request.method, url.pathname);
    const response = yield* discardReplacedAuthBody(withAllow, url.pathname);
    const preserveOAuth = shouldPreserveOAuth(response, url.pathname);
    const adapted = preserveOAuth ? response : yield* adaptBetterAuthError(response);
    const httpResponse = yield* fromWebResponse(
      adapted,
      request.method === "GET" && url.pathname === "/api/auth/get-session"
        ? {
            hasCookie: feedbackSessionCookie(request) !== undefined,
            feedback: config.feedback,
            sql,
          }
        : undefined,
    );
    return preserveOAuth ? preserveOAuthError(httpResponse) : httpResponse;
  });
}

function makeWellKnownHandler(auth: AuthServer["Service"], config: HttpConfig["Service"]) {
  return Effect.gen(function* () {
    const webReq = new Request(
      `${config.appOrigin}/api/auth/.well-known/oauth-authorization-server`,
      { method: "GET" },
    );
    const webRes = yield* withDrizzleSqlContext(() => auth.handler(webReq)).pipe(Effect.orDie);
    return yield* fromWebResponse(webRes);
  });
}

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
