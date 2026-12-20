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

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "QUERY"] as const;
const isAbsolutePath = Schema.is(Schema.TemplateLiteral(["/", Schema.String]));
const routes = FindMyWay.make<KnownRouteIdentity>({ maxParamLength: 2048 });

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
  for (const candidate of methods) {
    const fallback = routes.find(candidate, path);
    if (fallback !== undefined) {
      return { route: fallback.handler.route, operation: fallback.handler.operation };
    }
  }
  return undefined;
};

const methodsFor = (path: string) => {
  const allowed = Arr.filter(methods, (candidate) => Boolean(routes.find(candidate, path)));
  return allowed.includes("GET") && !allowed.includes("HEAD") ? [...allowed, "HEAD"] : allowed;
};

const methodMismatch = (
  response: HttpServerResponse.HttpServerResponse,
  method: string,
  path: string,
) => {
  if (response.status !== 404) return response;
  const allow = methodsFor(path);
  if (allow.length === 0 || Arr.some(allow, (candidate) => candidate === method)) return response;
  return HttpServerResponse.empty({
    status: 405,
    headers: { ...response.headers, allow: Arr.join(allow, ", ") },
    cookies: response.cookies,
  });
};

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isString = Schema.is(Schema.String);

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
const normalize = Effect.fnUntraced(function* (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
  path: string,
  method: string,
) {
  if (oauthErrorBodies.has(response.body)) return response;
  if (response.status === 500) return internalError(response, requestId);
  const isJson = isJsonMediaType(response.headers["content-type"]);
  const decoded = isJson
    ? yield* HttpServerResponse.toClientResponse(response).json.pipe(
        Effect.orElseSucceed(() => undefined),
      )
    : undefined;
  const body = isObject(decoded) ? decoded : {};
  const knownResource =
    response.status === 404 && Arr.some(methodsFor(path), (candidate) => candidate === method);
  const fields = knownResource && !isString(body["_tag"]) ? { ...body, _tag: "NotFound" } : body;
  return HttpServerResponse.setBody(
    response,
    HttpBody.jsonUnsafe(
      makeApiErrorBody(
        response.status,
        importExecution.test(path)
          ? { ...fields, requestId, hint: "Check import status before submitting again." }
          : fields,
      ),
    ),
  );
});

export const normalizeApiError = Effect.fnUntraced(function* (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
  method: string,
  requestTarget: string,
) {
  const path = apiPath(requestTarget);
  if (response.status < 400 || response.status >= 600 || !isApiPath(path)) return response;
  return yield* normalize(methodMismatch(response, method, path), requestId, path, method);
});
