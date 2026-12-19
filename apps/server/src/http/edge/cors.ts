import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { apiPath, isOpenApiPath } from "../apiPaths";
import { HttpConfig } from "../config";

const restPrefix = /^\/api\/v1\//i;

export const CorsLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const { corsOrigins, trustedOrigins } = yield* HttpConfig;
    if (corsOrigins.length === 0) return;

    const withCors = (origins: ReadonlyArray<string>, extraHeaders: ReadonlyArray<string> = []) =>
      HttpMiddleware.cors({
        allowedOrigins: (origin) => origins.includes(origin),
        credentials: true,
        exposedHeaders: [
          "Allow",
          "Content-Disposition",
          "ETag",
          "Idempotent-Replayed",
          "Location",
          "MCP-Protocol-Version",
          "MCP-Session-Id",
          "Retry-After",
          "WWW-Authenticate",
          "X-Request-Id",
          ...extraHeaders,
        ],
      });

    const restCors = withCors(corsOrigins, [
      "Deprecation",
      "Sunset",
      "Link",
      "RateLimit",
      "RateLimit-Policy",
    ]);
    const mcpCors = withCors(Arr.filter(corsOrigins, (origin) => trustedOrigins.has(origin)));
    yield* router.addGlobalMiddleware((handle) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
        const pathname = apiPath(request.url);
        if (pathname === "/mcp") return mcpCors(handle);
        if (restPrefix.test(pathname) || isOpenApiPath(pathname)) return restCors(handle);
        return handle;
      }),
    );
  }),
);
