import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpTraceContext from "effect/http/HttpTraceContext";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import type * as Types from "effect/Types";
import type { ResolvedEdgeConfig } from "../../config-contract";
import { defectType, emitPreAdmissionOutcome } from "../../logging/diagnostics";
import {
  type CloudTrace,
  freshRequestId,
  freshSpanId,
  isUuid,
  parseCloudTrace,
  RequestLogContext,
  type RequestLogContextValue,
  UNTRUSTED_CORRELATION_HEADERS,
} from "../../logging/trace";
import { apiPath, isApiPath } from "../apiPaths";
import { HttpConfig } from "../config";
import { matchKnownRoute, normalizeApiError } from "./apiErrors";
import { hasOriginSecret } from "./originSecret";

const HEADER = "x-request-id";
const EMPTY_BAGGAGE: ReadonlyMap<string, HttpTraceContext.BaggageEntry> = new Map();

/**
 * Edge intermediary trust configuration read at ingress without requiring `HttpConfig`
 * in standalone test routers. Provided by `TrustedIntermediaryLive` in `HttpCoreRoutesLive`.
 */
const TrustedIntermediary = Context.Reference<ResolvedEdgeConfig | undefined>(
  "kvitbit/server/TrustedIntermediary",
  { defaultValue: () => undefined },
);

export const TrustedIntermediaryLive: Layer.Layer<never, never, HttpConfig> = HttpConfig.pipe(
  Effect.map((config) => config.edge),
  Layer.effect(TrustedIntermediary),
);

/**
 * Disables Effect's default HTTP server tracer, which parses untrusted `traceparent`/`b3`
 * headers and attaches raw unredacted URLs to spans. `withRequestLogging` opens the
 * trusted server span instead.
 */
export const TrustedTracingDisabledLive: Layer.Layer<never> = Layer.succeed(
  HttpMiddleware.TracerDisabledWhen,
)(() => true);

const withRequestLoggingMode = (verifiedOverride: boolean | undefined) =>
  Effect.fnUntraced(function* <A, E, R>(handle: Effect.Effect<A, E, R>) {
    if ((yield* RequestLogContext) !== undefined) return yield* handle;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const edge = yield* TrustedIntermediary;
    const verified = verifiedOverride ?? isVerifiedIntermediary(request, edge);
    return yield* runWithTrustedSpan(request, verified, handle);
  });

export const withRequestLogging = withRequestLoggingMode(undefined);
export const withVerifiedIntermediaryLogging = withRequestLoggingMode(true);

const applyRequestIds = Effect.fnUntraced(function* (
  handle: Effect.Effect<HttpServerResponse.HttpServerResponse, Types.unhandled>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const logContext = yield* RequestLogContext;
  const requestId = logContext?.requestId ?? freshRequestId();
  yield* Effect.annotateCurrentSpan("http.request.id", requestId);
  return yield* handle.pipe(
    Effect.catchDefect((defect) => handleHttpDefect(defect, requestId, logContext)),
    HttpEffect.withPreResponseHandler((_request, response) =>
      finalizeHttpResponse(response, requestId, request, logContext),
    ),
    Effect.ensuring(recordMatchedRoute(logContext)),
  );
}, withRequestLogging);

export const RequestIdsLive = Layer.merge(
  TrustedTracingDisabledLive,
  HttpRouter.middleware(applyRequestIds, { global: true }),
);

// --- Helpers (declared after callers for top-down readability and low complexity) --------------

const stripUntrustedHeaders = (
  headers: Headers.Headers,
  trustedRequestId: string,
): Headers.Headers => {
  let cleaned = headers;
  for (const name of UNTRUSTED_CORRELATION_HEADERS) {
    cleaned = Headers.remove(cleaned, name);
  }
  return Headers.set(cleaned, HEADER, trustedRequestId);
};

const isVerifiedIntermediary = (
  request: HttpServerRequest.HttpServerRequest,
  edge: ResolvedEdgeConfig | undefined,
): boolean =>
  edge !== undefined &&
  edge.provider === "cloudflare" &&
  edge.originSecret !== undefined &&
  hasOriginSecret(request, edge.originSecret);

const resolveTrustedIngress = (
  request: HttpServerRequest.HttpServerRequest,
  verified: boolean,
): { readonly requestId: string; readonly parentTrace: CloudTrace | undefined } => {
  if (!verified) {
    return { requestId: freshRequestId(), parentTrace: undefined };
  }
  const incomingId = request.headers[HEADER];
  return {
    requestId: isUuid(incomingId) ? incomingId : freshRequestId(),
    parentTrace: parseCloudTrace(request.headers["x-cloud-trace-context"]),
  };
};

const buildServerSpanOptions = (
  requestId: string,
  method: string,
  parentTrace: CloudTrace | undefined,
): Tracer.SpanOptionsNoTrace => {
  const attributes = { "http.request.id": requestId, "http.request.method": method };
  if (parentTrace === undefined) {
    return { kind: "server", root: true, attributes };
  }
  return {
    kind: "server",
    parent: Tracer.externalSpan({
      traceId: parentTrace.traceId,
      spanId: parentTrace.spanId ?? freshSpanId(),
      sampled: parentTrace.sampled,
    }),
    attributes,
  };
};

const makeLogContext = (
  request: HttpServerRequest.HttpServerRequest,
  requestId: string,
  span: Tracer.Span,
  parentTrace: CloudTrace | undefined,
): RequestLogContextValue => {
  const path = apiPath(request.url);
  const known = matchKnownRoute({ method: request.method, requestTarget: request.url });
  const trace: CloudTrace = parentTrace ?? {
    traceId: span.traceId,
    spanId: span.spanId,
    sampled: span.sampled,
  };
  const logContext: RequestLogContextValue = {
    requestId,
    trace,
    traceSource: parentTrace !== undefined ? "verified_intermediary" : "internal",
    channel: path === "/mcp" ? "mcp" : "http",
  };
  if (known !== undefined) logContext.operation = known.operation;
  return logContext;
};

const finalizeSpan = (span: Tracer.Span, logContext: RequestLogContextValue): Effect.Effect<void> =>
  Effect.sync(() => {
    span.attribute("http.route", logContext.route ?? "<unmatched>");
    if (logContext.operation !== undefined) {
      span.attribute("kvitbit.operation", logContext.operation);
    }
  });

const runWithTrustedSpan = <A, E, R>(
  request: HttpServerRequest.HttpServerRequest,
  verified: boolean,
  handle: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  const { requestId, parentTrace } = resolveTrustedIngress(request, verified);
  const sanitizedRequest = request.modify({
    headers: stripUntrustedHeaders(request.headers, requestId),
  });
  const spanOptions = buildServerSpanOptions(requestId, request.method, parentTrace);

  return Effect.useSpan("http.request", spanOptions, (span) => {
    const logContext = makeLogContext(request, requestId, span, parentTrace);
    return handle.pipe(
      Effect.ensuring(finalizeSpan(span, logContext)),
      Effect.annotateLogs({ requestId }),
      Effect.provideService(RequestLogContext, logContext),
      Effect.provideService(HttpServerRequest.HttpServerRequest, sanitizedRequest),
      Effect.provideService(HttpTraceContext.CurrentBaggage, EMPTY_BAGGAGE),
    );
  });
};

const shouldEmitPreAdmissionOutcome = (
  status: number,
  path: string,
  logContext: RequestLogContextValue | undefined,
): boolean => {
  if (logContext?.admitted === true) return false;
  if (status === 405 || status === 415 || status === 426) return true;
  if (status === 404) return isApiPath(path) && logContext?.route === undefined;
  return status === 429 && isApiPath(path);
};

const handleHttpDefect = Effect.fnUntraced(function* <D>(
  defect: D,
  requestId: string,
  logContext: RequestLogContextValue | undefined,
) {
  // Never log raw defect text or stack arguments across the privacy boundary: the span
  // records only the defect's class name.
  yield* Effect.annotateCurrentSpan("error.type", defectType(defect));
  yield* Effect.logError("Unhandled HTTP error").pipe(
    Effect.annotateLogs({
      event: "unhandled_http_defect",
      failureClass: "internal_error",
    }),
  );
  if (logContext?.admitted !== true) {
    yield* emitPreAdmissionOutcome({
      status: 500,
      failureClass: "internal_error",
      reason: "internal_error",
      commitCertainty: "unknown",
      recommendedAction: "contact_support",
      observationSource: "http_edge",
    });
  }
  return HttpServerResponse.jsonUnsafe(
    { _tag: "InternalError", requestId },
    { status: 500, headers: { "cache-control": "no-store" } },
  );
});

const finalizeHttpResponse = Effect.fnUntraced(function* (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
  request: HttpServerRequest.HttpServerRequest,
  logContext: RequestLogContextValue | undefined,
) {
  const normalized = yield* normalizeApiError({
    response,
    requestId,
    requestTarget: request.url,
  });
  yield* Effect.annotateCurrentSpan("http.response.status_code", normalized.status);
  yield* Effect.when(
    emitPreAdmissionOutcome({
      status: normalized.status,
      observationSource: "http_edge",
    }),
    Effect.succeed(
      shouldEmitPreAdmissionOutcome(normalized.status, apiPath(request.url), logContext),
    ),
  );
  return HttpServerResponse.setHeader(normalized, HEADER, requestId);
});

const recordMatchedRoute = (logContext: RequestLogContextValue | undefined): Effect.Effect<void> =>
  Effect.withFiberSucceed((fiber) => {
    const route = Context.getOrUndefined(fiber.context, HttpRouter.RouteContext)?.route.path;
    if (logContext !== undefined && route !== undefined) logContext.route = route;
  });
