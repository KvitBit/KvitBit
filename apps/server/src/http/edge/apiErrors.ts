import { Api, makeApiErrorBody } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  apiDocsRoute,
  apiPath,
  isApiPath,
  isJsonMediaType,
  openApiPaths,
  webhooksSchemaRoute,
} from "../apiPaths";

type RegisterableMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const REGISTERABLE_METHODS: ReadonlyArray<RegisterableMethod> = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
];

const ALLOW_ORDER = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "QUERY"] as const;

const isAbsolutePath = Schema.is(Schema.TemplateLiteral(["/", Schema.String]));

export type RouteEntry = readonly [method: string, path: HttpRouter.PathInput];

const collectApiRouteEntries = (): ReadonlyArray<RouteEntry> => {
  const entries: Array<RouteEntry> = [];
  HttpApi.reflect(Api, {
    onGroup: () => undefined,
    onEndpoint: ({ endpoint }) => {
      if (isAbsolutePath(endpoint.path)) entries.push([endpoint.method, endpoint.path]);
    },
  });
  for (const path of openApiPaths) entries.push(["GET", path]);
  entries.push(apiDocsRoute, webhooksSchemaRoute);
  return entries;
};

/** Every REST / OpenAPI / docs / schema route whose 405 responses are registered on `HttpRouter`. */
export const apiRouteEntries: ReadonlyArray<RouteEntry> = collectApiRouteEntries();

const matchesParamSibling = (staticPath: string, candidatePath: string): boolean => {
  if (staticPath === candidatePath) return false;
  const target = Str.split("/")(staticPath);
  const pattern = Str.split("/")(candidatePath);
  if (target.length !== pattern.length) return false;
  return Arr.every(pattern, (segment, index) => {
    const actual = target[index];
    if (actual === undefined) return false;
    return segment === actual || (Str.startsWith(":")(segment) && !Str.startsWith(":")(actual));
  });
};

const groupAllowedMethods = (
  entries: ReadonlyArray<RouteEntry>,
): ReadonlyMap<HttpRouter.PathInput, Set<string>> => {
  const grouped = new Map<HttpRouter.PathInput, Set<string>>();
  for (const [method, path] of entries) {
    const allowed = grouped.get(path) ?? new Set<string>();
    allowed.add(method);
    if (method === "GET") allowed.add("HEAD");
    grouped.set(path, allowed);
  }
  return grouped;
};

const effectiveMethodsFor = (
  path: HttpRouter.PathInput,
  grouped: ReadonlyMap<HttpRouter.PathInput, Set<string>>,
): ReadonlySet<string> => {
  const merged = new Set(grouped.get(path));
  for (const [candidatePath, candidateMethods] of grouped) {
    if (!matchesParamSibling(path, candidatePath)) continue;
    for (const method of candidateMethods) merged.add(method);
  }
  return merged;
};

const formatAllowHeader = (allowed: ReadonlySet<string>): string =>
  Arr.join(
    Arr.filter(ALLOW_ORDER, (method) => allowed.has(method)),
    ", ",
  );

const methodNotAllowedResponse = (allow: string) =>
  Effect.succeed(
    HttpServerResponse.jsonUnsafe(makeApiErrorBody(405, {}), {
      status: 405,
      headers: { allow },
    }),
  );

/**
 * Registers 405 Method Not Allowed handlers directly on the real `HttpRouter` for every
 * non-allowed method on each mounted path (excluding `OPTIONS` for CORS and methods owned by
 * parameterized sibling routes).
 */
export const registerMethodNotAllowed = Effect.fn("registerMethodNotAllowed")(function* (
  router: HttpRouter.HttpRouter,
  entries: ReadonlyArray<RouteEntry>,
) {
  const grouped = groupAllowedMethods(entries);
  for (const path of grouped.keys()) {
    const effective = effectiveMethodsFor(path, grouped);
    const handler = methodNotAllowedResponse(formatAllowHeader(effective));
    for (const method of REGISTERABLE_METHODS) {
      if (effective.has(method)) continue;
      yield* router.add(method, path, handler);
    }
  }
});

const oauthErrorBodies = new WeakSet<HttpBody.HttpBody>();

export const preserveOAuthError = (response: HttpServerResponse.HttpServerResponse) => {
  if (response.body._tag !== "Empty") oauthErrorBodies.add(response.body);
  return response;
};

const internalError = (response: HttpServerResponse.HttpServerResponse, requestId: string) =>
  response.pipe(
    HttpServerResponse.setBody(HttpBody.jsonUnsafe(makeApiErrorBody(500, { requestId }))),
    HttpServerResponse.setHeader("cache-control", "no-store"),
  );

/**
 * Ensures 500s on `/api/*` carry a correlated `InternalError` envelope (`cache-control: no-store`)
 * and wraps empty or non-JSON 4xx/5xx framework responses with the canonical error envelope
 * without re-parsing JSON responses that are already natively encoded.
 */
export const normalizeApiError = ({
  response,
  requestId,
  requestTarget,
}: {
  readonly response: HttpServerResponse.HttpServerResponse;
  readonly requestId: string;
  readonly requestTarget: string;
}): HttpServerResponse.HttpServerResponse => {
  const path = apiPath(requestTarget);
  if (response.status < 400 || response.status >= 600 || !isApiPath(path)) return response;
  if (oauthErrorBodies.has(response.body)) return response;
  if (response.status === 500) return internalError(response, requestId);
  if (response.body._tag !== "Empty" && isJsonMediaType(response.headers["content-type"])) {
    return response;
  }
  return HttpServerResponse.setBody(
    response,
    HttpBody.jsonUnsafe(makeApiErrorBody(response.status, {})),
  );
};
