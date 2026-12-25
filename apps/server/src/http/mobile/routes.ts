/**
 * Raw HttpRouter routes for Expo Updates v1, Android releases, and Android App Links
 * (http-mcp-contracts section 5, board contract #929).
 *
 * Routes:
 *   GET /api/mobile/updates/manifest
 *   GET /api/mobile/updates/assets/:sha256
 *   GET /api/mobile/releases/latest
 *   GET /api/mobile/releases/:version/apk
 *   GET /.well-known/assetlinks.json
 */

import {
  MOBILE_MIN_SUPPORTED_JS_API_VERSION,
  MOBILE_MIN_SUPPORTED_VERSION_CODE,
  makeApiErrorBody,
  type ReleaseInfo,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import {
  latestReleaseRoute,
  mobileAssetRoute,
  mobileManifestRoute,
  releaseApkRoute,
} from "../apiPaths";
import { registerMethodNotAllowed } from "../edge/apiErrors";
import { MobileConfig, type MobileConfigValues } from "./config";
import {
  androidPackage,
  apkContentType,
  apkFileName,
  assetKey,
  assetMetaKey,
  immutableCacheControl,
  isValidReleaseVersion,
  isValidSha256,
  latestPublicationKey,
  obtainiumImportUrl,
  parseAssetMeta,
  parsePublication,
  publicationPrefix,
  releaseApkKey,
  stagedPublicationPrefix,
} from "./layout";
import { buildManifestResponse, type HeaderReader, readManifestRequest } from "./manifest";
import { loadLatestRelease } from "./releases";
import { MobileStorage, type MobileStorageService } from "./storage";

const textEncoder = new TextEncoder();

const noStoreHeaders = { "cache-control": "no-store" } as const;

// Cloud Run caps non-chunked HTTP/1.1 responses at 32 MiB; omitting Content-Length above
// 16 MiB lets the HTTP server stream large APKs and assets with chunked transfer encoding.
const MAX_CONTENT_LENGTH_BYTES = 16 * 1024 * 1024;

const withBoundedContentLength = (
  headers: Readonly<Record<string, string>>,
  size: number | undefined,
): Readonly<Record<string, string>> =>
  size !== undefined && size <= MAX_CONTENT_LENGTH_BYTES
    ? { ...headers, "content-length": String(size) }
    : headers;

const headerReaderOf = (request: HttpServerRequest.HttpServerRequest): HeaderReader => ({
  get: (name) => Option.getOrNull(Headers.get(request.headers, name)),
});

const searchParamsOf = (request: HttpServerRequest.HttpServerRequest, origin: string) =>
  new URL(request.url, origin).searchParams;

const manifestStorageUnavailable = () =>
  HttpServerResponse.text("Mobile update storage is unavailable", {
    status: 503,
    headers: noStoreHeaders,
  });

const loadManifestPublication = Effect.fnUntraced(function* (
  storage: MobileStorageService,
  prefixes: readonly string[],
) {
  const keyGroups = yield* Effect.forEach(prefixes, (prefix) => storage.list(prefix), {
    concurrency: "unbounded",
  }).pipe(Effect.mapError(manifestStorageUnavailable));
  const latestKey = latestPublicationKey(Arr.flatten(keyGroups));
  if (latestKey === undefined) return;

  // An object removed between list and get means there is no update.
  const json = yield* storage.getText(latestKey).pipe(
    Effect.catchTag("MobileStorageNotFound", () => Effect.undefined),
    Effect.mapError(manifestStorageUnavailable),
  );
  if (json === undefined) return;

  return yield* parsePublication(json).pipe(
    Effect.catch((error) =>
      Effect.logError("Stored mobile update manifest is malformed", error).pipe(
        Effect.andThen(
          Effect.fail(
            HttpServerResponse.text("Stored mobile update manifest is malformed", {
              status: 500,
              headers: noStoreHeaders,
            }),
          ),
        ),
      ),
    ),
  );
});

const handleManifest = (config: MobileConfigValues, storage: MobileStorageService) =>
  Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
    const parsed = readManifestRequest({
      headers: headerReaderOf(request),
      query: searchParamsOf(request, config.appOrigin),
    });
    if (parsed._tag === "Rejected") {
      return HttpServerResponse.text(parsed.message, {
        status: parsed.status,
        headers: noStoreHeaders,
      });
    }

    const target = {
      channel: parsed.channel,
      platform: parsed.platform,
      runtimeVersion: parsed.runtimeVersion,
    };
    const prefixes = [
      publicationPrefix(target),
      stagedPublicationPrefix({
        ...target,
        jsApiVersion: MOBILE_MIN_SUPPORTED_JS_API_VERSION,
      }),
    ];

    const latest = yield* Effect.result(loadManifestPublication(storage, prefixes));
    if (latest._tag === "Failure") return latest.failure;

    const signingKeyPem = config.signingKeyPem.pipe(
      Option.map((redacted) => Redacted.value(redacted)),
      Option.getOrUndefined,
    );
    const built = yield* buildManifestResponse({
      request: parsed,
      latest: latest.success,
      origin: config.appOrigin,
      signingKeyPem,
    });
    if (built._tag === "SigningUnavailable") {
      return HttpServerResponse.text(built.message, {
        status: 503,
        headers: noStoreHeaders,
      });
    }

    const { "content-type": contentType, ...otherHeaders } = built.headers;
    return HttpServerResponse.uint8Array(textEncoder.encode(built.body), {
      status: 200,
      contentType,
      headers: otherHeaders,
    });
  });

const handleUpdateAsset = (storage: MobileStorageService) =>
  Effect.fnUntraced(function* () {
    const params = yield* HttpRouter.params;
    const sha256 = params["sha256"] ?? "";
    if (!isValidSha256(sha256)) {
      return HttpServerResponse.jsonUnsafe(makeApiErrorBody(404, { _tag: "NotFound" }), {
        status: 404,
        headers: noStoreHeaders,
      });
    }

    const streamResult = yield* Effect.result(storage.getStream(assetKey(sha256)));
    if (streamResult._tag === "Failure") {
      if (streamResult.failure._tag === "MobileStorageNotFound") {
        return HttpServerResponse.jsonUnsafe(makeApiErrorBody(404, { _tag: "NotFound" }), {
          status: 404,
          headers: noStoreHeaders,
        });
      }
      return HttpServerResponse.text("Mobile update storage is unavailable", {
        status: 503,
        headers: noStoreHeaders,
      });
    }

    const metaResult = yield* Effect.result(storage.getText(assetMetaKey(sha256)));
    let contentType = streamResult.success.contentType ?? "application/octet-stream";
    if (metaResult._tag === "Success") {
      const metadata = yield* Effect.result(parseAssetMeta(metaResult.success));
      if (metadata._tag === "Success") contentType = metadata.success.contentType;
    }

    const headers = withBoundedContentLength(
      {
        "cache-control": immutableCacheControl,
        "x-content-type-options": "nosniff",
      },
      streamResult.success.size,
    );

    return HttpServerResponse.stream(streamResult.success.stream, {
      status: 200,
      contentType,
      headers,
    });
  });

const handleLatestRelease = (config: MobileConfigValues, storage: MobileStorageService) =>
  Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
    const lookup = yield* loadLatestRelease(storage);
    if (lookup._tag === "Unavailable") {
      return HttpServerResponse.text("Mobile release storage is unavailable", {
        status: 503,
        headers: noStoreHeaders,
      });
    }
    if (lookup._tag === "Malformed") {
      return HttpServerResponse.text("Stored Android release metadata is malformed", {
        status: 500,
        headers: noStoreHeaders,
      });
    }
    if (lookup._tag === "Empty") {
      if (searchParamsOf(request, config.appOrigin).get("allowMissing") === "1") {
        return HttpServerResponse.empty({ status: 204, headers: noStoreHeaders });
      }
      return HttpServerResponse.jsonUnsafe(
        makeApiErrorBody(404, { _tag: "NotFound", error: "No Android release published" }),
        { status: 404, headers: noStoreHeaders },
      );
    }

    const payload: ReleaseInfo = {
      ...lookup.release,
      obtainiumUrl: obtainiumImportUrl(config.appOrigin),
      minSupportedVersionCode: Math.max(
        MOBILE_MIN_SUPPORTED_VERSION_CODE,
        lookup.release.minSupportedVersionCode ?? 0,
      ),
      minSupportedJsApiVersion: Math.max(
        MOBILE_MIN_SUPPORTED_JS_API_VERSION,
        lookup.release.minSupportedJsApiVersion ?? 0,
      ),
    };

    return HttpServerResponse.jsonUnsafe(payload, {
      status: 200,
      headers: { "cache-control": "public, max-age=300" },
    });
  });

const handleReleaseApk = (storage: MobileStorageService) =>
  Effect.fnUntraced(function* () {
    const params = yield* HttpRouter.params;
    const version = params["version"] ?? "";
    if (!isValidReleaseVersion(version)) {
      return HttpServerResponse.jsonUnsafe(makeApiErrorBody(404, { _tag: "NotFound" }), {
        status: 404,
        headers: noStoreHeaders,
      });
    }

    const streamResult = yield* Effect.result(storage.getStream(releaseApkKey(version)));
    if (streamResult._tag === "Failure") {
      if (streamResult.failure._tag === "MobileStorageNotFound") {
        return HttpServerResponse.jsonUnsafe(makeApiErrorBody(404, { _tag: "NotFound" }), {
          status: 404,
          headers: noStoreHeaders,
        });
      }
      return HttpServerResponse.text("Mobile release storage is unavailable", {
        status: 503,
        headers: noStoreHeaders,
      });
    }

    const headers = withBoundedContentLength(
      {
        "content-disposition": `attachment; filename="${apkFileName(version)}"`,
        "cache-control": immutableCacheControl,
        "x-content-type-options": "nosniff",
      },
      streamResult.success.size,
    );

    return HttpServerResponse.stream(streamResult.success.stream, {
      status: 200,
      contentType: apkContentType,
      headers,
    });
  });

const handleAssetLinks = (config: MobileConfigValues) => () =>
  Effect.succeed(
    HttpServerResponse.jsonUnsafe(
      config.androidAssetLinksSha256.length === 0
        ? []
        : [
            {
              relation: [
                "delegate_permission/common.handle_all_urls",
                "delegate_permission/common.get_login_creds",
              ],
              target: {
                namespace: "android_app",
                package_name: androidPackage,
                sha256_cert_fingerprints: config.androidAssetLinksSha256,
              },
            },
          ],
      {
        status: 200,
        headers: { "cache-control": "public, max-age=3600" },
      },
    ),
  );

/** Registers all 5 mobile updates, Android release, and App Links routes on `HttpRouter`. */
export const MobileRoutesLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const config = yield* MobileConfig;
    const storage = yield* MobileStorage;
    yield* router.add(...mobileManifestRoute, handleManifest(config, storage));
    yield* router.add(...mobileAssetRoute, handleUpdateAsset(storage));
    yield* router.add(...latestReleaseRoute, handleLatestRelease(config, storage));
    yield* router.add(...releaseApkRoute, handleReleaseApk(storage));
    yield* router.add("GET", "/.well-known/assetlinks.json", handleAssetLinks(config));
    yield* registerMethodNotAllowed(router, [
      mobileManifestRoute,
      mobileAssetRoute,
      latestReleaseRoute,
      releaseApkRoute,
    ]);
  }),
).pipe(
  HttpRouter.provideRequest(
    Signature.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto)),
  ),
);
