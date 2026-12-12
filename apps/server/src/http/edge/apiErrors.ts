import { Api, makeApiErrorBody } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FindMyWay from "effect/http/FindMyWay";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Schema from "effect/Schema";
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

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "QUERY"] as const;
const isAbsolutePath = Schema.is(Schema.TemplateLiteral(["/", Schema.String]));
const routes = FindMyWay.make<true>({ maxParamLength: 2048 });

// Reflect the route configurations without coupling matching to the OpenAPI response schemas.
HttpApi.reflect(Api, {
  onGroup: () => undefined,
  onEndpoint: ({ endpoint }) => {
    if (isAbsolutePath(endpoint.path)) routes.on(endpoint.method, endpoint.path, true);
  },
});

for (const path of openApiPaths) routes.on("GET", path, true);
for (const [method, path] of [
  apiDocsRoute,
  webhooksSchemaRoute,
  mobileManifestRoute,
  mobileAssetRoute,
  latestReleaseRoute,
  releaseApkRoute,
  feedbackRoute,
])
  routes.on(method, path, true);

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
    HttpBody.jsonUnsafe(makeApiErrorBody(response.status, fields)),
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
