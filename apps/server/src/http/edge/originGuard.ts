import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { emitPreAdmissionOutcome } from "../../logging/diagnostics";
import { freshRequestId, RequestLogContext } from "../../logging/trace";
import { HttpConfig } from "../config";
import { internalApiCaller } from "./internalCaller";
import { hasOriginSecret } from "./originSecret";
import { withRequestLogging, withVerifiedIntermediaryLogging } from "./requestId";

const forbidden = HttpServerResponse.empty({
  status: 403,
  headers: { "cache-control": "no-store" },
});

const rejectOrigin = withRequestLogging(
  Effect.gen(function* () {
    const logContext = yield* RequestLogContext;
    const requestId = logContext?.requestId ?? freshRequestId();
    yield* Effect.annotateCurrentSpan("http.response.status_code", 403);
    yield* emitPreAdmissionOutcome({
      status: 403,
      failureClass: "origin_secret_rejected",
      reason: "origin_secret_rejected",
      commitCertainty: "none",
      recommendedAction: "none",
      observationSource: "ingress",
    });
    return HttpServerResponse.setHeader(forbidden, "x-request-id", requestId);
  }),
);

export const OriginGuardLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const { edge } = yield* HttpConfig;
    if (edge.provider !== "cloudflare" || edge.originSecret === undefined) return;
    const secret = edge.originSecret;
    yield* router.addGlobalMiddleware((handle) =>
      Effect.flatMap(internalApiCaller, (caller) => {
        if (Option.isSome(caller)) return handle;
        return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
          if (hasOriginSecret(request, secret)) return withVerifiedIntermediaryLogging(handle);
          if (Str.split(request.url, "?")[0] === "/healthz") return handle;
          return rejectOrigin;
        });
      }),
    );
  }),
);
