import { makeApiErrorBody } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

/**
 * Demo transport: an in-browser Effect `HttpClient` for `/api/*` used when `VITE_KVITBIT_DEMO=1`,
 * so every screen renders realistic data without apps/server or monkey-patching `globalThis.fetch`.
 * Handlers return the encoded wire form of the contract's success schema, or use `status` to set
 * an HTTP status.
 *
 * Each page group owns one handler file (src/demo/<group>.ts); src/demo/index.ts combines them.
 */
interface DemoRequest {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly body: unknown;
}

export interface DemoRoute {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path below the origin, `:name` segments captured, e.g. "/api/v1/workspaces/:workspaceId/contacts". */
  readonly path: string;
  readonly respond: (req: DemoRequest) => unknown;
}

interface DemoStatus {
  readonly status: number;
  readonly body: object | null | undefined;
  readonly __demo: true;
}

export const status: {
  (body: DemoStatus["body"]): (code: number) => DemoStatus;
  (code: number, body: DemoStatus["body"]): DemoStatus;
} = Fn.dual(2, (code: number, body: DemoStatus["body"]) => ({
  status: code,
  body,
  __demo: true,
}));

const escapePattern = Str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const captureParams = Str.replace(/\\?:(\w+)/g, "(?<$1>[^/]+)");
const compile = (pattern: string): RegExp =>
  new RegExp(`^${captureParams(escapePattern(pattern))}/?$`);

interface RouteMatch {
  readonly route: DemoRoute;
  readonly params: Record<string, string>;
}

export const match: {
  (method: string, path: string): (routes: ReadonlyArray<DemoRoute>) => RouteMatch | undefined;
  (routes: ReadonlyArray<DemoRoute>, method: string, path: string): RouteMatch | undefined;
} = Fn.dual(3, (routes: ReadonlyArray<DemoRoute>, method: string, path: string) => {
  for (const route of routes) {
    if (route.method !== method) continue;
    const m = compile(route.path).exec(path);
    if (m !== null) return { route, params: { ...(m.groups ?? {}) } };
  }
});

const trailingSlashes = /\/+$/;

const pathSegments = (path: string): ReadonlyArray<string> =>
  Arr.filter(Str.split("/")(Str.replace(trailingSlashes, "")(path)), Str.isNonEmpty);

/** True when an earlier route pattern matches every path that a later route pattern could match. */
const pathShadows = (earlier: string, later: string): boolean => {
  const earlierParts = pathSegments(earlier);
  const laterParts = pathSegments(later);
  if (earlierParts.length !== laterParts.length) return false;
  return Arr.every(
    earlierParts,
    (segment, index) => Str.startsWith(":")(segment) || segment === laterParts[index],
  );
};

export class ShadowedDemoRouteError extends Schema.TaggedError<
  ShadowedDemoRouteError,
  { readonly brand: unique symbol }
>()("ShadowedDemoRouteError", {
  message: Schema.String,
  method: Schema.String,
  earlierPath: Schema.String,
  shadowedPath: Schema.String,
}) {}

/** Fails with `ShadowedDemoRouteError` if any earlier route silently shadows a later route. */
export const assertNoShadowedDemoRoutes = (
  routes: ReadonlyArray<DemoRoute>,
): Effect.Effect<void, ShadowedDemoRouteError> => {
  for (let i = 0; i < routes.length; i++) {
    const earlier = routes[i];
    if (earlier === undefined) continue;
    for (let j = i + 1; j < routes.length; j++) {
      const later = routes[j];
      if (later === undefined || earlier.method !== later.method) continue;
      if (pathShadows(earlier.path, later.path)) {
        return Effect.fail(
          ShadowedDemoRouteError.make({
            method: earlier.method,
            earlierPath: earlier.path,
            shadowedPath: later.path,
            message: `Demo route ${earlier.method} ${earlier.path} shadows ${later.method} ${later.path}`,
          }),
        );
      }
    }
  }
  return Effect.void;
};

export const isStatus = Schema.is(
  Schema.Struct({ status: Schema.Finite, body: Schema.Unknown, __demo: Schema.Literal(true) }),
);

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const isApiPath = Str.startsWith("/api/");
const isErrorPayload = Schema.is(Schema.Record(Schema.String, Schema.Json));
const textDecoder = new TextDecoder();

const browserOrigin = (): string => {
  const location = globalThis.location;
  return location === undefined || location.origin === "null"
    ? "http://localhost"
    : location.origin;
};

const decodeTextBody = (text: string): unknown =>
  text === "" ? null : Option.getOrElse(parseJson(text), () => text);

const readHttpBody = (
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<unknown, HttpClientError.HttpClientError> => {
  if (request.method === "GET" || request.method === "HEAD") return Effect.succeed(null);
  const { body } = request;
  switch (body._tag) {
    case "Empty":
      return Effect.succeed(null);
    case "Uint8Array":
      return Effect.succeed(decodeTextBody(body.text ?? textDecoder.decode(body.body)));
    case "Raw":
      return Effect.succeed(Predicate.isString(body.body) ? decodeTextBody(body.body) : body.body);
    case "FormData":
      return Effect.succeed(body.formData);
    case "Stream":
      return Stream.mapError(
        body.stream,
        (cause) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.EncodeError({ request, cause }),
          }),
      ).pipe(
        Stream.mkArrayBuffer,
        Effect.map((buffer) => decodeTextBody(textDecoder.decode(buffer))),
      );
  }
};

const respond = (
  found: RouteMatch | undefined,
  method: string,
  url: URL,
  body: DemoRequest["body"],
): Response => {
  if (found === undefined) {
    return Response.json(makeApiErrorBody(404, undefined), { status: 404 });
  }
  const out = found.route.respond({
    method,
    path: url.pathname,
    params: found.params,
    query: url.searchParams,
    body,
  });
  if (out instanceof Response) return out;
  if (isStatus(out)) {
    const responseBody =
      out.status >= 400
        ? makeApiErrorBody(out.status, isErrorPayload(out.body) ? out.body : undefined)
        : out.body;
    return Response.json(responseBody, { status: out.status });
  }
  return out === undefined ? new Response(null, { status: 204 }) : Response.json(out);
};

export interface DemoHttpClientOptions {
  readonly routes: ReadonlyArray<DemoRoute>;
  readonly fallback: HttpClient.HttpClient;
  readonly latencyMs?: number;
  readonly origin?: string;
}

/**
 * Effect `HttpClient` that intercepts same-origin `/api/*` requests via demo routes and forwards
 * every other request to `fallback`, with zero `globalThis.fetch` mutation.
 */
export const makeDemoHttpClient = ({
  routes,
  fallback,
  latencyMs = 120,
  origin,
}: DemoHttpClientOptions): HttpClient.HttpClient =>
  HttpClient.make(
    Effect.fn("demoHttpClient")(function* (request, url) {
      const targetOrigin = origin ?? browserOrigin();
      if (url.origin !== targetOrigin || !isApiPath(url.pathname)) {
        return yield* fallback.execute(request);
      }
      const body = yield* readHttpBody(request);
      const found = match(routes, request.method, url.pathname);
      if (latencyMs > 0) yield* Effect.sleep(latencyMs);
      return HttpClientResponse.fromWeb(request, respond(found, request.method, url, body));
    }),
  );
