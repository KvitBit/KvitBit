import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { HttpConfig } from "../config";
import { HEALTHZ_PATH } from "../health";
import { internalApiCaller } from "./internalCaller";
import { hasOriginSecret } from "./originSecret";

const forbidden = HttpServerResponse.empty({
  status: 403,
  headers: { "cache-control": "no-store" },
});

export const OriginGuardLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const { edge } = yield* HttpConfig;
    if (edge.provider !== "cloudflare" || edge.originSecret === undefined) return;
    const secret = edge.originSecret;
    yield* router.addGlobalMiddleware((handle) =>
      Effect.flatMap(internalApiCaller, (caller) => {
        if (Option.isSome(caller)) return handle;
        return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
          Str.split(request.url, "?")[0] === HEALTHZ_PATH || hasOriginSecret(request, secret)
            ? handle
            : Effect.succeed(forbidden),
        );
      }),
    );
  }),
);
