import { WEBHOOKS_SCHEMA_PATH } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Str from "effect/String";

export const openApiMetadataPaths = ["/api/v1/openapi.json", "/api/openapi.json"] as const;
export const openApiPaths = [
  ...openApiMetadataPaths,
  "/openapi.json",
  "/.well-known/openapi.json",
] as const;
export const apiDocsRoute = ["GET", "/api/v1/docs"] as const;
export const webhooksSchemaRoute = ["GET", WEBHOOKS_SCHEMA_PATH] as const;
export const feedbackRoute = ["POST", "/api/feedback"] as const;
export const mobileManifestRoute = ["GET", "/api/mobile/updates/manifest"] as const;
export const mobileAssetRoute = ["GET", "/api/mobile/updates/assets/:sha256"] as const;
export const latestReleaseRoute = ["GET", "/api/mobile/releases/latest"] as const;
export const releaseApkRoute = ["GET", "/api/mobile/releases/:version/apk"] as const;

const pathEnd = /[?;#]/;
const repeatedSlashes = Str.replace(/\/{2,}/g, "/");
const apiPrefix = /^\/api(?:\/|$)/i;
const oauthProtocolPath =
  /^\/api\/auth\/oauth2\/(?:authorize|consent|token|revoke|register|introspect|userinfo)\/?$/i;

export const apiPath = (requestTarget: string) =>
  repeatedSlashes(Str.split(requestTarget, pathEnd)[0]);

export const isOpenApiPath = (path: string) => Arr.some(openApiPaths, (alias) => path === alias);
export const isApiPath = (path: string) => apiPrefix.test(path) || isOpenApiPath(path);
export const isOAuthProtocolPath = (path: string) => oauthProtocolPath.test(path);

export const isJsonMediaType = (header: string | null | undefined) =>
  Str.toLowerCase(Str.trim(Str.split(header ?? "", ";")[0])) === "application/json";
