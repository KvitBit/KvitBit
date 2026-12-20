import {
  Api,
  MCP_PATH,
  MCP_PDF_DOWNLOAD_PATH,
  MCP_TRANSFER_PATH,
  makeApiErrorBody,
  OAUTH_PROTECTED_RESOURCE_METADATA_PATH,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FindMyWay from "effect/http/FindMyWay";
import * as HttpBody from "effect/http/HttpBody";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  apiDocsRoute,
  apiPath,
  feedbackRoute,
  isApiPath,
  isJsonMediaType,
  latestReleaseRoute,
  mobileAssetRoute,
  mobileManifestRoute,
  openApiPaths,
  releaseApkRoute,
  webhooksSchemaRoute,
} from "../apiPaths";

export interface KnownRouteIdentity {
  readonly route: string;
  readonly operation: string;
}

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
const routes = FindMyWay.make<KnownRouteIdentity>({ maxParamLength: 2048 });

export type RouteEntry = readonly [method: string, path: HttpRouter.PathInput];

// Reflect the route configurations without coupling matching to the OpenAPI response schemas.
HttpApi.reflect(Api, {
  onGroup: () => undefined,
  onEndpoint: ({ group, endpoint }) => {
    if (isAbsolutePath(endpoint.path)) {
      routes.on(endpoint.method, endpoint.path, {
        route: endpoint.path,
        operation: `${group.identifier}.${endpoint.identifier}`,
      });
    }
  },
});

for (const path of openApiPaths) {
  routes.on("GET", path, { route: path, operation: "api.openapi" });
}
const extraRoutes = [
  [apiDocsRoute[0], apiDocsRoute[1], "api.docs"],
  [webhooksSchemaRoute[0], webhooksSchemaRoute[1], "api.webhooksSchema"],
  [mobileManifestRoute[0], mobileManifestRoute[1], "mobile.manifest"],
  [mobileAssetRoute[0], mobileAssetRoute[1], "mobile.asset"],
  [latestReleaseRoute[0], latestReleaseRoute[1], "mobile.latestRelease"],
  [releaseApkRoute[0], releaseApkRoute[1], "mobile.releaseApk"],
  [feedbackRoute[0], feedbackRoute[1], "feedback.submit"],
] as const;
for (const [method, path, operation] of extraRoutes) {
  routes.on(method, path, { route: path, operation });
}

const findApiRoute = (method: string, path: string): KnownRouteIdentity | undefined => {
  const direct = routes.find(method, path);
  if (direct !== undefined) return direct.handler;
  if (method === "HEAD") return routes.find("GET", path)?.handler;
  return undefined;
};

const matchNonApiRoute = (method: string, path: string): KnownRouteIdentity | undefined => {
  const lowerMethod = Str.toLowerCase(method);
  if (path === MCP_PATH) return { route: MCP_PATH, operation: `mcp.${lowerMethod}` };
  if (path === MCP_PDF_DOWNLOAD_PATH)
    return { route: MCP_PDF_DOWNLOAD_PATH, operation: "mcp.pdfDownload" };
  if (path === MCP_TRANSFER_PATH) return { route: MCP_TRANSFER_PATH, operation: "mcp.transfer" };
  if (
    path === OAUTH_PROTECTED_RESOURCE_METADATA_PATH ||
    path === `${OAUTH_PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}`
  ) {
    return { route: path, operation: "mcp.metadata" };
  }
  if (path === "/healthz") return { route: "/healthz", operation: "health.live" };
  if (path === "/readyz") return { route: "/readyz", operation: "health.ready" };
  if (Str.startsWith("/api/auth/")(path) || path === "/api/auth") {
    return { route: "/api/auth/*", operation: "auth.handler" };
  }
  return undefined;
};

/**
 * Resolves a safe route template and stable operation name without exposing raw URL segments.
 * Preserves operation identity on pre-admission rejections and 405 method mismatches.
 */
export const matchKnownRoute = ({
  method,
  requestTarget,
}: {
  readonly method: string;
  readonly requestTarget: string;
}): KnownRouteIdentity | undefined => {
  const path = apiPath(requestTarget);
  const direct = findApiRoute(method, path) ?? matchNonApiRoute(method, path);
  if (direct !== undefined) return direct;
  for (const candidate of ALLOW_ORDER) {
    const fallback = routes.find(candidate, path);
    if (fallback !== undefined) {
      return { route: fallback.handler.route, operation: fallback.handler.operation };
    }
  }
  return undefined;
};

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

const importExecution = /\/imports\/execute\/?$/u;
const isObject = Schema.is(Schema.JsonObject);

const enrichImportExecutionError = Effect.fnUntraced(function* (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
) {
  const decoded = yield* HttpServerResponse.toClientResponse(response).json.pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const fields = isObject(decoded) ? decoded : {};
  return HttpServerResponse.setBody(
    response,
    HttpBody.jsonUnsafe(
      makeApiErrorBody(response.status, {
        ...fields,
        requestId,
        hint: "Check import status before submitting again.",
      }),
    ),
  );
});

/**
 * Ensures 500s on `/api/*` carry a correlated `InternalError` envelope (`cache-control: no-store`),
 * attaches recovery hints on `/imports/execute` errors, and wraps empty or non-JSON 4xx/5xx
 * framework responses with the canonical error envelope without re-parsing ordinary JSON responses.
 */
export const normalizeApiError = Effect.fnUntraced(function* ({
  response,
  requestId,
  requestTarget,
}: {
  readonly response: HttpServerResponse.HttpServerResponse;
  readonly requestId: string;
  readonly requestTarget: string;
}) {
  const path = apiPath(requestTarget);
  if (response.status < 400 || response.status >= 600 || !isApiPath(path)) return response;
  if (oauthErrorBodies.has(response.body)) return response;
  if (response.status === 500) return internalError(response, requestId);
  const hasJson =
    response.body._tag !== "Empty" && isJsonMediaType(response.headers["content-type"]);
  if (importExecution.test(path)) {
    return hasJson
      ? yield* enrichImportExecutionError(response, requestId)
      : HttpServerResponse.setBody(
          response,
          HttpBody.jsonUnsafe(
            makeApiErrorBody(response.status, {
              requestId,
              hint: "Check import status before submitting again.",
            }),
          ),
        );
  }
  if (hasJson) return response;
  return HttpServerResponse.setBody(
    response,
    HttpBody.jsonUnsafe(makeApiErrorBody(response.status, {})),
  );
});
