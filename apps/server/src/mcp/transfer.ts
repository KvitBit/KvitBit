/**
 * Signed file-transfer links for binary HTTP operations (http-mcp-contracts 6.10).
 *
 * The MCP tool validates the call and mints a short-lived HMAC token bound to the workspace,
 * user, grant, scopes and the exact API request. Redemption reloads the live grant and replays
 * that request through the API router, so the endpoint's own policy, limits and errors apply.
 */

import {
  httpEndpointPolicies,
  MCP_TRANSFER_PATH,
  MCP_TRANSFER_TOKEN_MAX_BYTES,
  MCP_TRANSFER_TTL_SECONDS,
  type McpFileTransfer,
  type Principal,
  Scope,
  type Transfer,
} from "@kvitbit/api-contract";
import { can } from "@kvitbit/core";
import { Caller, Locale, UserId, WorkspaceId, Workspaces } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { AuthenticatedMcpCaller } from "./caller";
import type { McpConfigValues } from "./config";
import { routeInternal } from "./internalRoute";
import { loadGrant, signaturesMatch, signEncodedPayload } from "./pdfDownload";

const TransferPayload = Schema.Struct({
  o: Schema.NonEmptyString, // operationId
  m: Schema.Literals(["GET", "POST", "PUT"]),
  p: Schema.NonEmptyString, // API path and query
  b: Schema.optional(Schema.String), // JSON body of a download request
  w: WorkspaceId,
  u: UserId,
  g: Schema.NonEmptyString,
  s: Schema.Array(Scope),
  a: Locale,
  e: Schema.Finite,
});
type TransferPayload = typeof TransferPayload.Type;

const encodePayload = Schema.encodeEffect(Schema.fromJsonString(TransferPayload));
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(TransferPayload));

// The prefix contains ".", which base64url PDF tokens never do, so the two token kinds that
// share one key can never verify as each other.
const sign = (config: McpConfigValues, encoded: string) =>
  signEncodedPayload(config.pdfDownloadKey, `mcp-transfer.${encoded}`);

const transferMethod = Schema.is(TransferPayload.fields.m);

class TransferTooLarge extends Schema.TaggedError<
  TransferTooLarge,
  { readonly brand: unique symbol }
>()("TransferTooLarge", { message: Schema.String }) {}

/** Mints the signed link for one validated binary tool call. */
export const mintTransfer = Effect.fnUntraced(function* (
  config: McpConfigValues,
  auth: AuthenticatedMcpCaller,
  request: {
    readonly operationId: string;
    readonly method: string;
    readonly url: URL;
    readonly body: string | undefined;
    readonly transfer: Transfer;
  },
) {
  const method = transferMethod(request.method) ? request.method : "GET";
  const nowMs = yield* Clock.currentTimeMillis;
  const expiresAtMs = nowMs + MCP_TRANSFER_TTL_SECONDS * 1000;
  const payload: TransferPayload = {
    o: request.operationId,
    m: method,
    p: `${request.url.pathname}${request.url.search}`,
    w: auth.grant.workspaceId,
    u: auth.principal.userId,
    g: auth.grant.grantId,
    s: auth.grant.scopes,
    a: auth.caller.locale,
    e: expiresAtMs,
    ...(request.body !== undefined && { b: request.body }),
  };
  const json = yield* encodePayload(payload).pipe(Effect.orDie);
  const encoded = Buffer.from(json, "utf8").toString("base64url");
  if (encoded.length > MCP_TRANSFER_TOKEN_MAX_BYTES) {
    return yield* TransferTooLarge.make({
      message: "The request is too large for a transfer link",
    });
  }
  const { transfer } = request;
  const result: McpFileTransfer = {
    _tag: "FileTransfer",
    direction: transfer.direction,
    method: transfer.direction === "download" ? "GET" : method,
    url: `${config.appOrigin}${MCP_TRANSFER_PATH}?token=${encoded}.${sign(config, encoded)}`,
    expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMs)),
    ...(transfer.direction === "upload" && {
      upload: {
        encoding: "multipart/form-data",
        field: "file",
        maxBytes: transfer.maxBytes,
        contentTypes: transfer.contentTypes,
      },
    }),
  };
  return result;
});

type TransferOperation = NonNullable<ReturnType<typeof transferOf>>;

/** Serves `GET|POST|PUT /mcp/transfers?token=…`. */
export const handleTransfer = Effect.fn("handleTransfer")(function* (
  config: McpConfigValues,
  request: HttpServerRequest.HttpServerRequest,
) {
  const link = yield* checkLink(config, request);
  if (HttpServerResponse.isHttpServerResponse(link)) return link;
  const principal = yield* authorizeTransfer(link.payload, link.operation);
  if (HttpServerResponse.isHttpServerResponse(principal)) return principal;
  const inner = yield* innerRequest(request, link.payload, link.operation.transfer).pipe(
    Effect.catch(Effect.succeed),
  );
  if (HttpServerResponse.isHttpServerResponse(inner)) return inner;
  return yield* routeInternal(inner, link.payload.o, principal).pipe(
    Effect.map(secureHeaders),
    Effect.orElseSucceed(() => failure(500, "Invalid API response")),
  );
});

/** Verifies the token and checks the request shape against the bound operation. */
const checkLink = Effect.fnUntraced(function* (
  config: McpConfigValues,
  request: HttpServerRequest.HttpServerRequest,
) {
  const token = new URL(request.url, config.appOrigin).searchParams.get("token") ?? "";
  const verified = yield* verifyTransferToken(config, token);
  if (Option.isNone(verified)) return invalidLink;
  const payload = verified.value;
  const operation = transferOf(payload.o);
  if (operation === undefined) return invalidLink;
  const { transfer } = operation;
  const rejected =
    methodRejection(request, payload, transfer) ??
    (transfer.direction === "upload" ? uploadRejection(request, transfer) : undefined);
  return rejected ?? { payload, operation };
});

/** Reloads the live grant and membership; returns the principal the replayed request runs as. */
const authorizeTransfer = Effect.fnUntraced(function* (
  payload: TransferPayload,
  operation: TransferOperation,
) {
  const lookup = yield* loadGrant(payload).pipe(Effect.result);
  if (lookup._tag === "Failure") return unavailable;
  if (Option.isNone(lookup.success)) return invalidLink;
  const grant = lookup.success.value;
  const scopes = Arr.filter(payload.s, (scope) => Arr.contains(grant.scopes, scope));
  const identity = { userId: payload.u, email: grant.email, locale: payload.a } as const;
  const workspaces = yield* Workspaces;
  const member = yield* workspaces
    .enter(Caller.account({ ...identity, channel: "mcp" }), payload.w, {
      scopes,
      channel: "mcp",
      client: { kind: "mcp", id: payload.g, name: grant.clientName },
    })
    .pipe(Effect.result);
  if (member._tag === "Failure") {
    return member.failure._tag === "Unavailable" ? unavailable : invalidLink;
  }
  if (!can(member.success, operation.action)) return failure(403, "Forbidden");
  const principal: Principal = {
    ...identity,
    channel: "mcp",
    credential: {
      _tag: "McpGrant",
      grantId: payload.g,
      clientId: grant.clientId,
      clientName: grant.clientName,
      workspaceId: payload.w,
      scopes,
    },
  };
  return principal;
});

/** Verifies the token's signature, schema and expiry. */
const verifyTransferToken = Effect.fnUntraced(function* (config: McpConfigValues, token: string) {
  const [encoded, signature, ...rest] = Str.split(token, ".");
  if (
    encoded === undefined ||
    signature === undefined ||
    rest.length > 0 ||
    encoded.length === 0 ||
    encoded.length > MCP_TRANSFER_TOKEN_MAX_BYTES ||
    !signaturesMatch(sign(config, encoded), signature)
  ) {
    return Option.none<TransferPayload>();
  }
  const payload = yield* decodePayload(Buffer.from(encoded, "base64url").toString("utf8")).pipe(
    Effect.option,
  );
  const nowMs = yield* Clock.currentTimeMillis;
  return Option.filter(payload, ({ e }) => nowMs <= e);
});

const transferOf = (operationId: string) => {
  const policy = httpEndpointPolicies.get(operationId);
  return policy !== undefined && "transfer" in policy && policy.transfer !== undefined
    ? { action: policy.action, transfer: policy.transfer }
    : undefined;
};

const methodRejection = (
  request: HttpServerRequest.HttpServerRequest,
  payload: TransferPayload,
  transfer: Transfer,
) => {
  const allowed = transfer.direction === "download" ? "GET" : payload.m;
  return request.method === allowed
    ? undefined
    : failure(405, `Use ${allowed} for this transfer link`, { allow: allowed });
};

const MULTIPART_ENVELOPE_BYTES = 64 * 1024;

/** Rejects an upload whose declared type or size the operation cannot accept, before any bytes. */
const uploadRejection = (
  request: HttpServerRequest.HttpServerRequest,
  transfer: Extract<Transfer, { readonly direction: "upload" }>,
) => {
  const contentType = Str.toLowerCase(request.headers["content-type"] ?? "");
  if (!Str.startsWith("multipart/form-data")(contentType)) {
    return failure(415, "Upload a multipart/form-data body with one part named file");
  }
  const declared = Number(request.headers["content-length"] ?? "0");
  return declared > transfer.maxBytes + MULTIPART_ENVELOPE_BYTES
    ? failure(413, `The file exceeds ${transfer.maxBytes} bytes`)
    : undefined;
};

/** Builds the in-process API request the token names. Uploads keep the caller's body stream. */
const innerRequest = (
  request: HttpServerRequest.HttpServerRequest,
  payload: TransferPayload,
  transfer: Transfer,
) => {
  if (transfer.direction === "upload") {
    const length = request.headers["content-length"];
    const headers = {
      "content-type": request.headers["content-type"] ?? "",
      ...(length !== undefined && { "content-length": length }),
    };
    return Effect.succeed(request.modify({ url: payload.p, headers: Headers.fromInput(headers) }));
  }
  return Effect.try({
    try: () =>
      HttpServerRequest.fromWeb(
        new Request(new URL(payload.p, "https://internal.kvitbit.invalid").href, {
          method: payload.m,
          headers:
            payload.b === undefined
              ? { accept: "*/*" }
              : { accept: "*/*", "content-type": "application/json" },
          body: payload.b ?? null,
        }),
      ),
    catch: () => invalidLink,
  });
};

const secureHeaders = (response: HttpServerResponse.HttpServerResponse) =>
  HttpServerResponse.setHeaders(response, {
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });

function failure(status: number, error: string, headers: Record<string, string> = {}) {
  return HttpServerResponse.jsonUnsafe(
    { error },
    {
      status,
      headers: {
        "cache-control": "private, no-store",
        "referrer-policy": "no-referrer",
        ...headers,
      },
    },
  );
}

const invalidLink = failure(404, "Invalid or expired transfer link");
const unavailable = failure(503, "File transfer temporarily unavailable");
