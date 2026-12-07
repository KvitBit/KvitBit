import { Api, makeApiErrorBody } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FindMyWay from "effect/http/FindMyWay";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "QUERY"] as const;
const isAbsolutePath = Schema.is(Schema.TemplateLiteral(["/", Schema.String]));
const routes = FindMyWay.make<true>({ maxParamLength: Number.POSITIVE_INFINITY });

// Reflect the route configurations without coupling matching to the OpenAPI response schemas.
HttpApi.reflect(Api, {
  onGroup: () => undefined,
  onEndpoint: ({ endpoint }) => {
    if (isAbsolutePath(endpoint.path)) routes.on(endpoint.method, endpoint.path, true);
  },
});

routes.on("GET", "/api/v1/openapi.json", true);
routes.on("GET", "/api/v1/docs", true);
routes.on("GET", "/api/mobile/updates/manifest", true);
routes.on("GET", "/api/mobile/updates/assets/:sha256", true);
routes.on("GET", "/api/mobile/releases/latest", true);
routes.on("GET", "/api/mobile/releases/:version/apk", true);
routes.on("POST", "/api/feedback", true);

const methodMismatch = (
  response: HttpServerResponse.HttpServerResponse,
  method: string,
  path: string,
) => {
  if (response.status !== 404) return response;
  const allowed = Arr.filter(methods, (candidate) => Boolean(routes.find(candidate, path)));
  const allow =
    allowed.includes("GET") && !allowed.includes("HEAD") ? [...allowed, "HEAD"] : allowed;
  if (allow.length === 0 || Arr.some(allow, (candidate) => candidate === method)) return response;
  return HttpServerResponse.empty({
    status: 405,
    headers: { ...response.headers, allow: Arr.join(allow, ", ") },
    cookies: response.cookies,
  });
};

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isString = Schema.is(Schema.String);

const oauthProtocolPath = /^\/api\/auth\/oauth2\/(?:token|revoke|register|introspect|userinfo)\/?$/;

const normalize = Effect.fnUntraced(function* (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
  path: string,
) {
  const isJson = Str.split(response.headers["content-type"] ?? "", ";")[0] === "application/json";
  const decoded = isJson
    ? yield* HttpServerResponse.toClientResponse(response).json.pipe(
        Effect.orElseSucceed(() => undefined),
      )
    : undefined;
  const body = isObject(decoded) ? decoded : {};
  if (oauthProtocolPath.test(path) && isString(body["error"])) {
    return HttpServerResponse.setBody(response, HttpBody.jsonUnsafe(body));
  }
  const internal = response.status === 500;
  const fields = internal ? { requestId } : body;
  const result = HttpServerResponse.setBody(
    response,
    HttpBody.jsonUnsafe(makeApiErrorBody(response.status, fields)),
  );
  return internal ? HttpServerResponse.setHeader(result, "cache-control", "no-store") : result;
});

export const normalizeApiError = Effect.fnUntraced(function* (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
  method: string,
  path: string,
) {
  if (
    response.status < 400 ||
    response.status >= 600 ||
    (path !== "/api" && !Str.startsWith("/api/")(path))
  )
    return response;
  return yield* normalize(methodMismatch(response, method, path), requestId, path);
});
