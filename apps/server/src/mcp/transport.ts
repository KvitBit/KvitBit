/**
 * Hybrid stateless/stateful MCP Streamable HTTP JSON-RPC 2.0 dispatcher (ADR-0016,
 * http-mcp-contracts sections 6.1, 6.8).
 *
 * - Supported protocol versions: `2025-11-25`, `2025-06-18`, `2025-03-26` (default when header
 *   absent). Unsupported versions answer 400.
 * - `POST /mcp`: JSON response mode; batches rejected; notifications answer 202 Accepted.
 *   Stateless clients without `MCP-Session-Id` stay supported; `initialize` mints a session.
 * - `GET /mcp`: Cloud Run-safe SSE (`Accept: text/event-stream` else 406) with `Last-Event-ID`.
 * - `DELETE /mcp`: terminates session and clears subscriptions (204 No Content).
 * - Origin validated when present (foreign origin -> 403); body limit 1 MB (413).
 */

import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_MAX_SUBSCRIPTIONS_PER_SESSION,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SESSION_HEADER,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  RATE_LIMITS,
} from "@kvitbit/api-contract";
import { IdGenerator } from "@kvitbit/core";
import * as Arr from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import type { PrincipalResolver } from "../auth/PrincipalResolver";
import { RateLimiter } from "../http/edge/RateLimiter";
import { requestIdFor } from "../http/edge/requestId";
import { type McpSessionRecord, McpSessionsRepo } from "../persistence/repos/mcpSessions";
import { SyncBroadcaster } from "../runtime/syncBroadcaster";
import {
  type AuthenticatedMcpCaller,
  authenticateMcpRequest,
  wwwAuthenticateHeader,
} from "./caller";
import type { McpConfigValues } from "./config";
import { encodeToolError, formatCoreErrorText } from "./errors";
import { MCP_SERVER_INSTRUCTIONS } from "./guide";
import {
  authorizeSubscribableUri,
  listResourceTemplates,
  listStaticResources,
  type McpResourceServices,
  readResource,
  verifySubscribableResource,
} from "./resources";
import {
  loadActiveSession,
  mintSession,
  parseLastEventId,
  sessionOwnerOf,
  sessionTimestamps,
  terminateSession,
} from "./sessions";
import { buildMcpSseStream } from "./sse";
import { callTool, listTools, type McpToolServices } from "./tools";

const MCP_BODY_MAX_BYTES = 1024 * 1024;

const SUPPORTED_VERSIONS = new Set<string>(MCP_SUPPORTED_PROTOCOL_VERSIONS);

type JsonRpcId = string | number | null;

const jsonRpcSuccess = <A>(
  id: JsonRpcId,
  result: A,
  headers: Record<string, string>,
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id, result }, { status: 200, headers });

const jsonRpcError = <A>(
  id: JsonRpcId,
  code: number,
  message: string,
  status: number,
  headers: Record<string, string>,
  data?: A,
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(
    {
      jsonrpc: "2.0",
      id,
      error: data === undefined ? { code, message } : { code, message, data },
    },
    { status, headers },
  );

const parseJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeEnvelope = Schema.decodeUnknownOption(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    method: Schema.String,
    id: Schema.optional(Schema.Unknown),
    params: Schema.optional(Schema.Unknown),
  }),
);
const decodeParams = Schema.decodeUnknownOption(Schema.JsonObject);
const isString = Schema.is(Schema.String);
const isId = Schema.is(Schema.Union([Schema.String, Schema.Finite, Schema.Null]));
const oversizedBody = { BodyTooLarge: true };

export type McpTransportServices =
  | PrincipalResolver
  | RateLimiter
  | McpToolServices
  | McpResourceServices
  | McpSessionsRepo
  | SyncBroadcaster
  | IdGenerator;

type ResponseHeaders = Record<string, string>;
type Response = HttpServerResponse.HttpServerResponse;

const protocolHeaders = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  config: McpConfigValues,
  baseHeaders: ResponseHeaders,
) {
  // Origin and protocol version are checked before authentication (section 6.1).
  const { origin: originHeader } = request.headers;
  if (originHeader !== undefined) {
    const normalized = URL.parse(originHeader)?.origin;
    if (normalized === undefined || !config.trustedOrigins.has(normalized)) {
      return yield* Effect.fail(
        jsonRpcError(null, -32000, `Invalid Origin: ${originHeader}`, 403, baseHeaders),
      );
    }
  }

  const requestedVersion = request.headers["mcp-protocol-version"];
  if (requestedVersion !== undefined && !SUPPORTED_VERSIONS.has(requestedVersion)) {
    return yield* Effect.fail(
      jsonRpcError(
        null,
        -32600,
        `Unsupported MCP-Protocol-Version: ${requestedVersion}`,
        400,
        baseHeaders,
      ),
    );
  }
  return {
    ...baseHeaders,
    "mcp-protocol-version": requestedVersion ?? MCP_DEFAULT_PROTOCOL_VERSION,
  };
});

const authenticate = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  config: McpConfigValues,
  baseHeaders: ResponseHeaders,
) {
  // OAuth 2.1 Bearer authentication uses PrincipalResolver.fromMcpBearer (rule A1).
  const authResult = yield* authenticateMcpRequest(config)(request).pipe(Effect.result);
  if (authResult._tag === "Failure") {
    const reason = authResult.failure.reason;
    return yield* Effect.fail(
      HttpServerResponse.jsonUnsafe(
        {
          error: reason === "missing" ? "unauthorized" : "invalid_token",
          reason,
        },
        {
          status: 401,
          headers: {
            ...baseHeaders,
            "www-authenticate": wwwAuthenticateHeader(config.appOrigin)(reason),
          },
        },
      ),
    );
  }
  return authResult.success;
});

const consumeGrantRateLimit = Effect.fnUntraced(function* (
  auth: AuthenticatedMcpCaller,
  responseHeaders: ResponseHeaders,
) {
  const rateLimiter = yield* RateLimiter;
  const rateDecision = yield* rateLimiter.consume(
    `mcp-grant:${auth.grant.grantId}`,
    RATE_LIMITS.mcpGrant,
  );
  if (!rateDecision.allowed) {
    return yield* Effect.fail(
      HttpServerResponse.jsonUnsafe(
        {
          _tag: "RateLimited",
          retryAfterSeconds: rateDecision.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            ...responseHeaders,
            "retry-after": String(Math.ceil(rateDecision.retryAfterSeconds)),
          },
        },
      ),
    );
  }
});

const exceedsBodyLimit = (length: string | undefined) => {
  const declaredLength = Number(length);
  return Number.isFinite(declaredLength) && declaredLength > MCP_BODY_MAX_BYTES;
};

const bodyTooLarge = (headers: ResponseHeaders) =>
  jsonRpcError(null, -32600, "Request body exceeds 1 MB limit", 413, headers);

const readBody = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  responseHeaders: ResponseHeaders,
) {
  if (exceedsBodyLimit(request.headers["content-length"])) {
    return yield* Effect.fail(bodyTooLarge(responseHeaders));
  }
  const rawBody = yield* request.arrayBuffer.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MCP_BODY_MAX_BYTES)),
    Effect.result,
  );
  if (rawBody._tag === "Failure") {
    const reason = rawBody.failure.reason;
    if (
      reason._tag === "RequestParseError" &&
      reason.reason !== undefined &&
      reason.reason in oversizedBody
    ) {
      return yield* Effect.fail(bodyTooLarge(responseHeaders));
    }
    return yield* Effect.fail(
      jsonRpcError(null, -32700, "Failed to read request body", 400, responseHeaders),
    );
  }
  return new Uint8Array(rawBody.success);
});

const parseRequest = Effect.fnUntraced(function* (
  rawBytes: Uint8Array,
  responseHeaders: ResponseHeaders,
) {
  const parsed = yield* parseJson(new TextDecoder().decode(rawBytes)).pipe(Effect.result);
  if (parsed._tag === "Failure") {
    return yield* Effect.fail(
      jsonRpcError(null, -32700, "Parse error: invalid JSON", 400, responseHeaders),
    );
  }

  if (Arr.isArray(parsed.success)) {
    return yield* Effect.fail(
      jsonRpcError(
        null,
        -32600,
        "Invalid Request: JSON-RPC batches are not supported",
        400,
        responseHeaders,
      ),
    );
  }
  const envelope = decodeEnvelope(parsed.success);
  if (Option.isNone(envelope)) {
    return yield* Effect.fail(jsonRpcError(null, -32600, "Invalid Request", 400, responseHeaders));
  }

  const { id: rawId, method, params: rawParams } = envelope.value;
  const hasId = rawId !== undefined;
  const id = isId(rawId) ? rawId : null;
  const params = Option.getOrElse(decodeParams(rawParams), () => ({}));

  // Notifications (no `id`) receive 202 Accepted with empty body.
  if (!hasId) {
    return yield* Effect.fail(HttpServerResponse.empty({ status: 202, headers: responseHeaders }));
  }
  return { id, method, params };
});

const initialize = Effect.fnUntraced(function* (
  id: JsonRpcId,
  params: Schema.JsonObject,
  auth: AuthenticatedMcpCaller,
  version: string,
  responseHeaders: ResponseHeaders,
) {
  const { protocolVersion: clientVersion } = params;
  const negotiatedVersion =
    isString(clientVersion) && SUPPORTED_VERSIONS.has(clientVersion)
      ? clientVersion
      : MCP_PROTOCOL_VERSION;
  const session = yield* mintSession(auth, negotiatedVersion);
  return jsonRpcSuccess(
    id,
    {
      protocolVersion: negotiatedVersion,
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: true, listChanged: false },
      },
      serverInfo: {
        name: MCP_SERVER_NAME,
        version,
      },
      instructions: MCP_SERVER_INSTRUCTIONS,
    },
    {
      ...responseHeaders,
      "mcp-protocol-version": negotiatedVersion,
      [MCP_SESSION_HEADER]: session.id,
    },
  );
});

const subscribeMethod = Effect.fnUntraced(function* (
  id: JsonRpcId,
  params: Schema.JsonObject,
  auth: AuthenticatedMcpCaller,
  session: Option.Option<McpSessionRecord>,
  responseHeaders: ResponseHeaders,
) {
  if (Option.isNone(session)) {
    return jsonRpcError(
      id,
      -32600,
      "MCP-Session-Id header is required for resources/subscribe",
      400,
      responseHeaders,
    );
  }
  const { uri } = params;
  if (!isString(uri) || uri.length === 0) {
    return jsonRpcError(id, -32602, "Invalid params: missing resource uri", 200, responseHeaders);
  }
  const verified = yield* verifySubscribableResource(uri, auth.caller).pipe(Effect.result);
  if (verified._tag === "Failure") {
    const err = verified.failure;
    if (err._tag === "ResourceInvalidParams") {
      return jsonRpcError(id, -32602, err.message, 200, responseHeaders);
    }
    const data = yield* encodeToolError(err);
    return jsonRpcError(id, -32002, formatCoreErrorText(auth.caller)(err), 200, responseHeaders, {
      ...data,
      uri,
    });
  }
  const repo = yield* McpSessionsRepo;
  const ids = yield* IdGenerator;
  const subId = yield* ids.next;
  const { now } = yield* sessionTimestamps;
  const outcome = yield* repo
    .subscribe({
      id: subId,
      workspaceId: auth.grant.workspaceId,
      sessionId: session.value.id,
      uri,
      maxSubscriptions: MCP_MAX_SUBSCRIPTIONS_PER_SESSION,
      now,
    })
    .pipe(Effect.orDie);
  if (outcome === "session_closed") {
    return jsonRpcError(id, -32001, "Session not found or expired", 404, responseHeaders);
  }
  if (outcome === "cap_exceeded") {
    return jsonRpcError(
      id,
      -32000,
      `Subscription limit reached (max ${MCP_MAX_SUBSCRIPTIONS_PER_SESSION} per session)`,
      200,
      responseHeaders,
    );
  }
  return jsonRpcSuccess(id, {}, responseHeaders);
});

const unsubscribeMethod = Effect.fnUntraced(function* (
  id: JsonRpcId,
  params: Schema.JsonObject,
  auth: AuthenticatedMcpCaller,
  session: Option.Option<McpSessionRecord>,
  responseHeaders: ResponseHeaders,
) {
  if (Option.isNone(session)) {
    return jsonRpcError(
      id,
      -32600,
      "MCP-Session-Id header is required for resources/unsubscribe",
      400,
      responseHeaders,
    );
  }
  const { uri } = params;
  if (!isString(uri) || uri.length === 0) {
    return jsonRpcError(id, -32602, "Invalid params: missing resource uri", 200, responseHeaders);
  }
  const repo = yield* McpSessionsRepo;
  yield* repo.unsubscribe(auth.grant.workspaceId, session.value.id, uri).pipe(Effect.orDie);
  return jsonRpcSuccess(id, {}, responseHeaders);
});

const callToolMethod = Effect.fnUntraced(function* (
  id: JsonRpcId,
  params: Schema.JsonObject,
  auth: AuthenticatedMcpCaller,
  responseHeaders: ResponseHeaders,
) {
  const { name } = params;
  if (!isString(name) || name.length === 0) {
    return jsonRpcError(id, -32602, "Invalid params: missing tool name", 200, responseHeaders);
  }
  const { arguments: args } = params;
  const result = yield* callTool(name, args, auth).pipe(Effect.result);
  if (result._tag === "Failure") {
    const err = result.failure;
    return jsonRpcError(
      id,
      -32602,
      err.message,
      200,
      responseHeaders,
      err._tag === "ToolInvalidParams" ? err.issues : undefined,
    );
  }
  return jsonRpcSuccess(id, result.success, responseHeaders);
});

const readResourceMethod = Effect.fnUntraced(function* (
  id: JsonRpcId,
  params: Schema.JsonObject,
  auth: AuthenticatedMcpCaller,
  responseHeaders: ResponseHeaders,
) {
  const { uri } = params;
  if (!isString(uri) || uri.length === 0) {
    return jsonRpcError(id, -32602, "Invalid params: missing resource uri", 200, responseHeaders);
  }
  const result = yield* readResource(uri, auth.caller).pipe(Effect.result);
  if (result._tag === "Failure") {
    const err = result.failure;
    if (err._tag === "ResourceInvalidParams") {
      return jsonRpcError(id, -32602, err.message, 200, responseHeaders);
    }
    const data = yield* encodeToolError(err);
    return jsonRpcError(
      id,
      -32002,
      formatCoreErrorText(auth.caller)(err),
      200,
      responseHeaders,
      data,
    );
  }
  return jsonRpcSuccess(id, { contents: result.success }, responseHeaders);
});

const dispatch = Effect.fnUntraced(function* (
  { id, method, params }: Effect.Success<ReturnType<typeof parseRequest>>,
  auth: AuthenticatedMcpCaller,
  session: Option.Option<McpSessionRecord>,
  config: McpConfigValues,
  responseHeaders: ResponseHeaders,
) {
  switch (method) {
    case "initialize":
      return yield* initialize(id, params, auth, config.version, responseHeaders);
    case "ping":
      return jsonRpcSuccess(id, {}, responseHeaders);
    case "tools/list":
      return jsonRpcSuccess(id, { tools: listTools(auth.caller) }, responseHeaders);
    case "tools/call":
      return yield* callToolMethod(id, params, auth, responseHeaders);
    case "resources/list":
      return jsonRpcSuccess(id, { resources: listStaticResources(auth.caller) }, responseHeaders);
    case "resources/templates/list":
      return jsonRpcSuccess(
        id,
        { resourceTemplates: listResourceTemplates(auth.caller) },
        responseHeaders,
      );
    case "resources/read":
      return yield* readResourceMethod(id, params, auth, responseHeaders);
    case "resources/subscribe":
      return yield* subscribeMethod(id, params, auth, session, responseHeaders);
    case "resources/unsubscribe":
      return yield* unsubscribeMethod(id, params, auth, session, responseHeaders);
    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`, 200, responseHeaders);
  }
});

const readSessionHeader = (request: HttpServerRequest.HttpServerRequest): string | undefined => {
  const raw = request.headers[MCP_SESSION_HEADER];
  return isString(raw) && raw.length > 0 ? raw : undefined;
};

const resolveOptionalSession = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  auth: AuthenticatedMcpCaller,
  responseHeaders: ResponseHeaders,
) {
  const sessionId = readSessionHeader(request);
  if (sessionId === undefined) {
    return { session: Option.none<McpSessionRecord>(), headers: responseHeaders };
  }
  const active = yield* loadActiveSession(sessionId, auth).pipe(Effect.orDie);
  if (Option.isNone(active)) {
    return yield* Effect.fail(
      jsonRpcError(null, -32001, "Session not found or expired", 404, responseHeaders),
    );
  }
  return {
    session: active,
    headers: { ...responseHeaders, [MCP_SESSION_HEADER]: active.value.id },
  };
});

export const handleMcpPost = Effect.fn("handleMcpPost")(
  (
    request: HttpServerRequest.HttpServerRequest,
    config: McpConfigValues,
  ): Effect.Effect<Response, never, McpTransportServices> => {
    const requestId = requestIdFor(request.headers["x-request-id"]);
    const baseHeaders = {
      "x-request-id": requestId,
      "cache-control": "no-store",
    };

    return Effect.gen(function* () {
      const headers = yield* protocolHeaders(request, config, baseHeaders);
      const auth = yield* authenticate(request, config, baseHeaders);
      yield* consumeGrantRateLimit(auth, headers);
      const bytes = yield* readBody(request, headers);
      const parsed = yield* parseRequest(bytes, headers).pipe(Effect.result);
      if (parsed._tag === "Failure") {
        // Validate session header on client notifications (202) too when present.
        if (parsed.failure.status === 202) {
          const resolved = yield* resolveOptionalSession(request, auth, headers);
          return HttpServerResponse.empty({ status: 202, headers: resolved.headers });
        }
        return parsed.failure;
      }
      if (parsed.success.method === "initialize") {
        return yield* dispatch(parsed.success, auth, Option.none(), config, headers);
      }
      const resolved = yield* resolveOptionalSession(request, auth, headers);
      return yield* dispatch(parsed.success, auth, resolved.session, config, resolved.headers);
    }).pipe(
      Effect.catch(Effect.succeed),
      Effect.catchDefect(() =>
        Effect.succeed(
          jsonRpcError(null, -32603, `Internal error (requestId: ${requestId})`, 500, baseHeaders),
        ),
      ),
    );
  },
);

const acceptsEventStream = (request: HttpServerRequest.HttpServerRequest): boolean => {
  const accept = request.headers["accept"];
  return isString(accept) && Str.includes("text/event-stream")(Str.toLowerCase(accept));
};

const parseSseRequestParams = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  headers: ResponseHeaders,
) {
  if (!acceptsEventStream(request)) {
    return yield* Effect.fail(
      jsonRpcError(
        null,
        -32000,
        "Not Acceptable: Accept header must include text/event-stream",
        406,
        headers,
      ),
    );
  }
  const sessionId = readSessionHeader(request);
  if (sessionId === undefined) {
    return yield* Effect.fail(
      jsonRpcError(null, -32600, "MCP-Session-Id header is required", 400, headers),
    );
  }
  const lastEventHeader = request.headers["last-event-id"];
  const parsedCursor = parseLastEventId(isString(lastEventHeader) ? lastEventHeader : undefined);
  if (!parsedCursor.valid) {
    return yield* Effect.fail(
      jsonRpcError(null, -32600, "Invalid Last-Event-ID header", 400, headers),
    );
  }
  return { sessionId, lastEventSeq: parsedCursor.seq };
});

const openSseSession = Effect.fnUntraced(function* (
  sessionId: string,
  auth: AuthenticatedMcpCaller,
  headers: ResponseHeaders,
) {
  const active = yield* loadActiveSession(sessionId, auth).pipe(Effect.orDie);
  if (Option.isNone(active)) {
    return yield* Effect.fail(
      jsonRpcError(null, -32001, "Session not found or expired", 404, headers),
    );
  }
  const owner = sessionOwnerOf(auth);
  const repo = yield* McpSessionsRepo;
  const { now, expiresAt } = yield* sessionTimestamps;
  const genOpt = yield* repo.openStream(sessionId, owner, now, expiresAt).pipe(Effect.orDie);
  if (Option.isNone(genOpt)) {
    return yield* Effect.fail(
      jsonRpcError(null, -32001, "Session not found or expired", 404, headers),
    );
  }
  return { session: active.value, owner, generation: genOpt.value };
});

const matchesSameGrant = (
  refreshed: AuthenticatedMcpCaller,
  original: AuthenticatedMcpCaller,
): boolean =>
  refreshed.grant.grantId === original.grant.grantId &&
  refreshed.principal.userId === original.principal.userId &&
  refreshed.grant.workspaceId === original.grant.workspaceId;

const makeSseResponse = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  config: McpConfigValues,
  auth: AuthenticatedMcpCaller,
  headers: ResponseHeaders,
) {
  const { sessionId, lastEventSeq } = yield* parseSseRequestParams(request, headers);
  const { session, owner, generation } = yield* openSseSession(sessionId, auth, headers);
  const broadcaster = yield* SyncBroadcaster;
  const services = yield* Effect.context<McpTransportServices>();
  const effectiveVersion = request.headers["mcp-protocol-version"] ?? session.protocolVersion;

  const recheckCaller = authenticateMcpRequest(config)(request).pipe(
    Effect.map((refreshed) =>
      matchesSameGrant(refreshed, auth) ? Option.some(refreshed.caller) : Option.none(),
    ),
    Effect.orElseSucceed(() => Option.none()),
    Effect.provideContext(services),
  );

  // Register SyncBroadcaster BEFORE initialReplay so writes after HTTP 200 are never missed.
  const subscription = yield* broadcaster
    .subscribe(owner.workspaceId)
    .pipe(
      Effect.catchTag("Unavailable", () =>
        Effect.fail(jsonRpcError(null, -32000, "Event stream unavailable", 503, headers)),
      ),
    );
  const sseStream = (yield* buildMcpSseStream({
    sessionId,
    owner,
    generation,
    protocolVersion: effectiveVersion,
    initialCaller: auth.caller,
    lastEventSeq,
    subscription,
    recheckCaller,
    authorizeUri: (caller, uri) => authorizeSubscribableUri({ caller, uri }),
  })).pipe(Stream.provideContext(services));

  return HttpServerResponse.stream(sseStream, {
    status: 200,
    contentType: "text/event-stream",
    headers: {
      ...headers,
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      [MCP_SESSION_HEADER]: sessionId,
    },
  });
});

export const handleMcpGet = Effect.fn("handleMcpGet")(
  (
    request: HttpServerRequest.HttpServerRequest,
    config: McpConfigValues,
  ): Effect.Effect<Response, never, McpTransportServices | Scope.Scope> => {
    const requestId = requestIdFor(request.headers["x-request-id"]);
    const baseHeaders = {
      "x-request-id": requestId,
      "cache-control": "no-store",
    };

    return Effect.gen(function* () {
      const headers = yield* protocolHeaders(request, config, baseHeaders);
      const auth = yield* authenticate(request, config, baseHeaders);
      yield* consumeGrantRateLimit(auth, headers);
      return yield* makeSseResponse(request, config, auth, headers);
    }).pipe(
      Effect.catch(Effect.succeed),
      Effect.catchDefect(() =>
        Effect.succeed(
          jsonRpcError(null, -32603, `Internal error (requestId: ${requestId})`, 500, baseHeaders),
        ),
      ),
    );
  },
);

export const handleMcpDelete = Effect.fn("handleMcpDelete")(
  (
    request: HttpServerRequest.HttpServerRequest,
    config: McpConfigValues,
  ): Effect.Effect<Response, never, McpTransportServices> => {
    const requestId = requestIdFor(request.headers["x-request-id"]);
    const baseHeaders = {
      "x-request-id": requestId,
      "cache-control": "no-store",
    };

    return Effect.gen(function* () {
      const headers = yield* protocolHeaders(request, config, baseHeaders);
      const auth = yield* authenticate(request, config, baseHeaders);
      yield* consumeGrantRateLimit(auth, headers);
      const sessionId = readSessionHeader(request);
      if (sessionId === undefined) {
        return yield* Effect.fail(
          jsonRpcError(null, -32600, "MCP-Session-Id header is required", 400, headers),
        );
      }
      const closed = yield* terminateSession(sessionId, auth).pipe(Effect.orDie);
      if (!closed) {
        return yield* Effect.fail(
          jsonRpcError(null, -32001, "Session not found or expired", 404, headers),
        );
      }
      return HttpServerResponse.empty({ status: 204, headers });
    }).pipe(
      Effect.catch(Effect.succeed),
      Effect.catchDefect(() =>
        Effect.succeed(
          jsonRpcError(null, -32603, `Internal error (requestId: ${requestId})`, 500, baseHeaders),
        ),
      ),
    );
  },
);
