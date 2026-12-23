/**
 * The API-wide `SchemaErrors` middleware wraps the endpoint's security middleware. Besides the
 * `request.malformed` transform it carries the per-request response rules of section 3.2 and
 * 3.3 that need no handler code:
 *
 * - a fresh `RequestOutcome` per request; a replayed request answers `Idempotent-Replayed: true`;
 * - error headers: `Retry-After` (429, and 503 when `retryAfterSeconds` is set), `ETag` of the
 *   current revision on 412, `WWW-Authenticate: Bearer realm="kvitbit"` on 401 for bearer callers.
 *
 * Success `ETag: "<revision>"` headers are emitted directly from typed revisions in handlers via
 * `withRevisionTag` without re-parsing serialized response bytes.
 */

import { entityTag, SchemaErrors, schemaErrorToInvalid } from "@kvitbit/api-contract";
import { makeRequestOutcome } from "@kvitbit/core";
import type { Invalid } from "@kvitbit/domain/contract";
import { RequestOutcome } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import type * as Types from "effect/Types";

import { logUnavailable } from "../../logging/dependency";
import {
  classifyBoundaryFailure,
  emitPreAdmissionOutcome,
  isPreAdmissionEdgeError,
} from "../../logging/diagnostics";
import { RequestLogContext } from "../../logging/trace";

export const SchemaErrorsLive = Layer.succeed(
  SchemaErrors,
  SchemaErrors.of(
    Effect.fnUntraced(function* (handler, { group, endpoint }) {
      const outcome = yield* makeRequestOutcome;
      const request = yield* HttpServerRequest.HttpServerRequest;
      yield* recordApiRouteContext(group.identifier, endpoint.identifier, endpoint.path);

      const response = yield* handler.pipe(
        Effect.provideService(RequestOutcome, outcome),
        Effect.catchIf(isHttpApiSchemaError, mapSchemaDecodeError),
        Effect.tapError(logUnavailable),
        Effect.tapError(emitIfPreAdmissionError),
        Effect.tapError((error) =>
          errorHeaders(error, request.headers["authorization"] !== undefined),
        ),
      );
      return yield* finalizeApiResponse(response, outcome);
    }),
  ),
);

// --- Helpers (declared after SchemaErrorsLive for top-down readability and low complexity) -----

const isHttpApiSchemaError = (
  error: Invalid | Types.unhandled,
): error is Types.unhandled & HttpApiError.HttpApiSchemaError =>
  HttpApiError.HttpApiSchemaError.is(error);

const mapSchemaDecodeError = Effect.fnUntraced(function* (
  error: Types.unhandled & HttpApiError.HttpApiSchemaError,
) {
  const mapped = yield* schemaErrorToInvalid(error).pipe(Effect.result);
  if (mapped._tag === "Success") return mapped.success;
  // HttpApiBuilder turns response-side schema errors into defects.
  if (HttpApiError.HttpApiSchemaError.is(mapped.failure)) {
    return yield* Effect.fail(error);
  }
  yield* emitPreAdmissionOutcome({
    status: 422,
    failureClass: "invalid",
    reason: "request.malformed",
    commitCertainty: "none",
    recommendedAction: "correct",
    observationSource: "http_edge",
  });
  return yield* mapped.failure;
});

const recordApiRouteContext = Effect.fnUntraced(function* (
  groupId: string,
  endpointId: string,
  matchedRoute: string,
) {
  const logContext = yield* RequestLogContext;
  const operation = `${groupId}.${endpointId}`;
  if (logContext !== undefined) {
    logContext.route = matchedRoute;
    logContext.operation = operation;
    logContext.admitted = true;
  }
  yield* Effect.annotateCurrentSpan("http.route", matchedRoute);
  yield* Effect.annotateCurrentSpan("kvitbit.operation", operation);
});

const finalizeApiResponse = Effect.fnUntraced(function* (
  response: HttpServerResponse.HttpServerResponse,
  outcome: RequestOutcome["Service"],
) {
  if (yield* outcome.replayed) {
    yield* header("idempotent-replayed", "true");
  }
  return response;
});

const header = (name: string, value: string) =>
  HttpEffect.appendPreResponseHandler((_request, response) =>
    response.pipe(HttpServerResponse.setHeader(name, value), Effect.succeed),
  );

const tagOf = (error: Invalid | Types.unhandled): string | undefined =>
  Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : undefined;

const numberField = (error: Invalid | Types.unhandled, field: string): number | undefined =>
  Predicate.hasProperty(error, field) && Predicate.isNumber(error[field])
    ? error[field]
    : undefined;

/** Headers the error table of section 3.3 attaches to an error response. */
const errorHeaders = (
  error: Invalid | Types.unhandled,
  hasAuthorization: boolean,
): Effect.Effect<void, never, HttpServerRequest.HttpServerRequest> => {
  switch (tagOf(error)) {
    case "RateLimited":
    case "Unavailable": {
      const seconds = numberField(error, "retryAfterSeconds");
      if (seconds !== undefined) return header("retry-after", String(Math.ceil(seconds)));
      return Effect.void;
    }
    case "PreconditionFailed": {
      const revision = numberField(error, "currentRevision");
      if (revision !== undefined) return header("etag", entityTag(revision));
      return Effect.void;
    }
    case "Unauthorized": {
      const challenge = Effect.when(
        header("www-authenticate", 'Bearer realm="kvitbit"'),
        Effect.succeed(hasAuthorization),
      );
      return Effect.asVoid(challenge);
    }
    default:
      return Effect.void;
  }
};

const emitIfPreAdmissionError = Effect.fnUntraced(function* (error: Invalid | Types.unhandled) {
  if (!isPreAdmissionEdgeError(error)) return;
  const classified = classifyBoundaryFailure(error);
  yield* emitPreAdmissionOutcome({
    status: classified.status ?? 400,
    failureClass: classified.failureClass,
    reason: classified.reason,
    dependency: classified.dependency,
    commitCertainty: "none",
    recommendedAction: classified.recommendedAction,
    observationSource: "http_edge",
  });
});
