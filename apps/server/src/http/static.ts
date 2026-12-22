/**
 * Static asset mounts (board agreements #871, #873, #877, #878):
 * - `KVITBIT_PWA_DIR` -> `/app/` (SPA fallback to `/app/index.html`; `no-cache` on `index.html`,
 *   `sw.js`, `manifest.webmanifest`; `public, max-age=31536000, immutable` on hashed assets).
 * - `KVITBIT_WEB_DIR` -> `/` (SPA fallback to `/index.html` excluding `/api`, `/mcp`, `/app/`,
 *   `/assets/`, `/.well-known`; `no-cache` on `index.html`; `immutable` on `/assets/*`).
 *
 * Absent or non-existent directories are simply not mounted. Path traversal is rejected.
 */

import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { Routes } from "@kvitbit/ui-port/routes";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Headers from "effect/http/Headers";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Str from "effect/String";
import { POSTHOG_PROXY_PATH } from "./analyticsProxy";
import { apiPath, isApiPath } from "./apiPaths";
import { HttpConfig, type HttpConfigValues } from "./config";
import { loadLatestRelease } from "./mobile/releases";
import { MobileStorage, type MobileStorageService } from "./mobile/storage";
import { prefersMarkdown } from "./site/accept";
import { publicPages } from "./site/pages";
import { type AndroidReleaseLink, publicPageResponse } from "./site/publicResponse";
import {
  isRestrictedPath,
  markdownType,
  noIndex,
  originTrialTokens,
  textResponse,
} from "./site/response";
import {
  emptySsrDeps,
  loadSsrDeps,
  loadSsrRenderer,
  renderSsrIntoTemplate,
  type SsrRenderer,
  type SsrSessionDeps,
} from "./site/ssr";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

const androidReleaseLink = Effect.fnUntraced(function* (
  path: string,
  mobileStorage: Option.Option<MobileStorageService>,
): Effect.fn.Return<{
  readonly link: AndroidReleaseLink | undefined;
  readonly preload: AndroidReleaseLink | null | undefined;
}> {
  if (path !== "/android") {
    return { link: undefined, preload: undefined };
  }
  if (Option.isNone(mobileStorage)) return { link: undefined, preload: null };
  const lookup = yield* loadLatestRelease(mobileStorage.value);
  if (lookup._tag === "Found") return { link: lookup.release, preload: lookup.release };
  if (lookup._tag === "Empty") return { link: undefined, preload: null };
  return { link: undefined, preload: undefined };
});

const webHandler = Effect.fn("serveWeb")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  rootDir: string,
  origin: string,
  trial: string,
  mobileStorage: Option.Option<MobileStorageService>,
  ssrRenderer: Option.Option<SsrRenderer>,
  ssrDeps: SsrSessionDeps,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = new URL(request.url, "http://localhost");
  const { pathname } = url;
  const canonicalPath = canonicalWebPath(pathname);
  const page = Arr.findFirst(
    publicPages,
    (entry) => entry.path === canonicalPath || Arr.contains(entry.aliases ?? [], canonicalPath),
  );
  const indexPath = safeResolve(path, rootDir, "index.html");
  if (
    Option.isSome(page) &&
    indexPath !== undefined &&
    (yield* isPathType(fs, indexPath, "File"))
  ) {
    const accept = Option.getOrUndefined(Headers.get(request.headers, "accept"));
    const release = yield* androidReleaseLink(page.value.path, mobileStorage);
    return yield* publicPageResponse(
      fs,
      indexPath,
      page.value,
      origin,
      trial,
      accept,
      release.link,
      {
        renderer: ssrRenderer,
        request,
        deps: ssrDeps,
        androidRelease: release.preload,
      },
    );
  }
  const response = yield* webAsset(fs, path, rootDir, url, request, ssrRenderer, ssrDeps);
  return HttpServerResponse.setHeaders(
    response,
    webResponseHeaders(pathname, trial, response.headers["content-type"]),
  );
});

const trailingSlash = /\/$/;

const canonicalWebPath = (pathname: string) =>
  pathname === "/index.html" || pathname === "/" ? "/" : Str.replace(trailingSlash, "")(pathname);

const serveSsrIndex = Effect.fn("serveSsrIndex")(function* (
  fs: FileSystem.FileSystem,
  indexPath: string,
  request: HttpServerRequest.HttpServerRequest,
  ssrRenderer: Option.Option<SsrRenderer>,
  ssrDeps: SsrSessionDeps,
) {
  const template = yield* Effect.orDie(fs.readFileString(indexPath));
  const { html, personalized } = yield* renderSsrIntoTemplate(
    ssrRenderer,
    template,
    request,
    ssrDeps,
  );
  const headers = personalized
    ? {
        "cache-control": "private, no-cache",
        "x-content-type-options": "nosniff",
        vary: "Cookie",
      }
    : {
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
      };
  return textResponse("text/html; charset=utf-8")(headers)(html);
});

const webAsset = Effect.fn("serveWebAsset")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  rootDir: string,
  url: URL,
  request: HttpServerRequest.HttpServerRequest,
  ssrRenderer: Option.Option<SsrRenderer>,
  ssrDeps: SsrSessionDeps,
) {
  if (isApiPath(apiPath(request.url))) return notFound;
  const { pathname, search } = url;
  const headOnly = request.method === "HEAD";
  const rel = pathname === "/" ? "index.html" : Str.slice(1)(pathname);
  const candidate = safeResolve(path, rootDir, rel);
  if (candidate !== undefined && (yield* isPathType(fs, candidate, "File"))) {
    return yield* serveFile(fs, path, candidate, webCacheControl(rel), headOnly);
  }
  if (isWebFallbackExcluded(pathname)) return notFound;
  // The consent and CLI authorize pages also have browser routes when their token is missing.
  const knownRoute =
    canonicalWebPath(pathname) === "/oauth/consent" ||
    canonicalWebPath(pathname) === "/cli/authorize" ||
    Option.isSome(Routes.fromPath(pathname + search, "/"));
  if (!knownRoute && prefersMarkdown(request.headers["accept"])) return markdownNotFound;
  const response = yield* webIndex(fs, path, rootDir, request, ssrRenderer, ssrDeps);
  return knownRoute ? response : htmlNotFound(response);
});

const webIndex = Effect.fn("serveWebIndex")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  rootDir: string,
  request: HttpServerRequest.HttpServerRequest,
  ssrRenderer: Option.Option<SsrRenderer>,
  ssrDeps: SsrSessionDeps,
) {
  const index = safeResolve(path, rootDir, "index.html");
  if (index === undefined || !(yield* isPathType(fs, index, "File"))) return notFound;
  const headOnly = request.method === "HEAD";
  if (headOnly || Option.isNone(ssrRenderer)) {
    return yield* serveFile(fs, path, index, "no-cache", headOnly);
  }
  return yield* serveSsrIndex(fs, index, request, ssrRenderer, ssrDeps);
});

const markdownNotFound = HttpServerResponse.text(
  `# 404 Page not found

The requested page does not exist.

- [Agent guide](/llms.txt)
- [Sitemap](/sitemap.xml)
- [Developer portal](/developers)
- [MCP documentation](/docs/mcp)
- [API documentation](/api/v1/docs)
`,
  {
    status: 404,
    contentType: markdownType,
    headers: {
      ...noIndex,
      vary: "Accept",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    },
  },
);

const htmlNotFound = (response: HttpServerResponse.HttpServerResponse) => {
  const vary = response.headers["vary"];
  return response.pipe(
    HttpServerResponse.setStatus(404),
    HttpServerResponse.setHeader("vary", vary === undefined ? "Accept" : `Accept, ${vary}`),
  );
};

const isPathType = (fs: FileSystem.FileSystem, filePath: string, type: FileSystem.File.Type) =>
  fs.stat(filePath).pipe(
    Effect.map((info) => info.type === type),
    Effect.catch((error) =>
      Effect.logDebug("Static path is not readable", error).pipe(Effect.as(false)),
    ),
  );

const decodePath = Option.liftThrowable(decodeURIComponent);
const LEADING_SLASHES = /^\/+/;
const HASHED_ASSET = /[.-][0-9a-f]{8,}\.[a-z0-9]+$/i;
const PUBLIC_SHARE = /^\/(?:i|s)\/[^/]+\/?$/;

/** Resolves `relativePath` strictly inside `rootDir`; returns undefined on traversal. */
const safeResolve = (
  path: Path.Path,
  rootDir: string,
  relativePath: string,
): string | undefined => {
  const decoded = decodePath(relativePath);
  if (Option.isNone(decoded) || Str.includes("\0")(decoded.value)) return undefined;
  const trimmed = Str.replace(LEADING_SLASHES, "")(decoded.value);
  const root = path.resolve(rootDir);
  const target = path.resolve(root, trimmed);
  if (target !== root && !Str.startsWith(root + path.sep)(target)) return undefined;
  return target;
};

const serveFile = Effect.fn("serveStaticFile")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  filePath: string,
  cacheControl: string,
  headOnly: boolean,
) {
  const bytes = headOnly ? new Uint8Array(0) : yield* Effect.orDie(fs.readFile(filePath));
  const size = headOnly
    ? yield* fs.stat(filePath).pipe(
        Effect.map((info) => info.size),
        Effect.catch((error) =>
          Effect.logDebug("Static file size is unreadable; sending 0", error).pipe(Effect.as(0)),
        ),
      )
    : bytes.byteLength;
  return HttpServerResponse.uint8Array(bytes, {
    status: 200,
    headers: {
      "content-type":
        CONTENT_TYPES[Str.toLowerCase(path.extname(filePath))] ?? "application/octet-stream",
      "cache-control": cacheControl,
      "x-content-type-options": "nosniff",
      "content-length": String(size),
    },
  });
});

const notFound = HttpServerResponse.empty({ status: 404 });

const PWA_NO_CACHE = new Set(["index.html", "sw.js", "manifest.webmanifest"]);

const isHashedAsset = (rel: string): boolean =>
  Str.startsWith("assets/")(rel) || Str.startsWith("_expo/static/")(rel) || HASHED_ASSET.test(rel);

const WEB_EXCLUDED_PREFIXES = [
  "/mcp/",
  "/dav/",
  "/app/",
  "/assets/",
  "/.well-known/",
  `${POSTHOG_PROXY_PATH}/`,
];
const WEB_EXCLUDED_EXACT = new Set([
  "/mcp",
  "/dav",
  "/app",
  "/assets",
  "/.well-known",
  POSTHOG_PROXY_PATH,
]);

const isWebFallbackExcluded = (pathname: string): boolean =>
  WEB_EXCLUDED_EXACT.has(pathname) ||
  Arr.some(WEB_EXCLUDED_PREFIXES, (prefix) => Str.startsWith(prefix)(pathname));

const pwaCacheControl = (relativePath: string): string => {
  if (PWA_NO_CACHE.has(relativePath)) return "no-cache";
  if (isHashedAsset(relativePath)) return "public, max-age=31536000, immutable";
  return "public, max-age=300";
};

const pwaHandler = Effect.fn("servePwa")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  rootDir: string,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const headOnly = Str.toUpperCase(request.method) === "HEAD";
  const url = new URL(request.url, "http://localhost");
  const pathname = url.pathname;
  if (pathname === "/app") {
    return HttpServerResponse.empty({
      status: 308,
      headers: { location: `/app/${url.search}`, "cache-control": "no-cache" },
    });
  }
  const rel = pathname === "/app/" ? "index.html" : Str.slice("/app/".length)(pathname);
  const candidate = safeResolve(path, rootDir, rel);

  if (candidate !== undefined && (yield* isPathType(fs, candidate, "File"))) {
    return yield* serveFile(fs, path, candidate, pwaCacheControl(rel), headOnly);
  }

  // Don't SPA-fallback missing static asset files under /app/_expo/static/ or /app/assets/
  if (Str.startsWith("assets/")(rel) || Str.startsWith("_expo/static/")(rel)) {
    return notFound;
  }

  const indexPath = safeResolve(path, rootDir, "index.html");
  if (indexPath !== undefined && (yield* isPathType(fs, indexPath, "File"))) {
    return yield* serveFile(fs, path, indexPath, "no-cache", headOnly);
  }
  return notFound;
});

const isWebHashedAsset = (rel: string): boolean =>
  !Str.startsWith("assets/brand/")(rel) && isHashedAsset(rel);

const webCacheControl = (relativePath: string): string => {
  if (relativePath === "index.html" || Str.endsWith(".webmanifest")(relativePath)) {
    return "no-cache";
  }
  if (isWebHashedAsset(relativePath)) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=300";
};

const originTrialHeaders = (trial: string, contentType: string | undefined) =>
  trial !== "" && Str.startsWith("text/html")(contentType ?? "") ? { "origin-trial": trial } : {};

const webResponseHeaders = (pathname: string, trial: string, contentType: string | undefined) => {
  const html = Str.startsWith("text/html")(contentType ?? "");
  const headers: Record<string, string> = html || isRestrictedPath(pathname) ? { ...noIndex } : {};
  // Share links and the CLI approval page carry bearer tokens in the URL.
  if (PUBLIC_SHARE.test(pathname) || canonicalWebPath(pathname) === "/cli/authorize") {
    headers["cache-control"] = "private, no-store";
    headers["referrer-policy"] = "no-referrer";
  }
  return { ...headers, ...originTrialHeaders(trial, contentType) };
};

export interface WebRoutesDeps {
  readonly mobileStorage: Option.Option<MobileStorageService>;
  readonly ssrDeps: SsrSessionDeps;
}

const mountPwaRoute = Effect.fnUntraced(function* (
  router: HttpRouter.HttpRouter,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  pwaDir: Option.Option<string>,
  trial: string,
) {
  if (Option.isNone(pwaDir) || !(yield* isPathType(fs, pwaDir.value, "Directory"))) return;
  yield* router.add(
    "GET",
    "/app/*",
    pwaHandler(fs, path, pwaDir.value).pipe(
      Effect.map((response) =>
        HttpServerResponse.setHeaders(response, {
          ...noIndex,
          ...originTrialHeaders(trial, response.headers["content-type"]),
        }),
      ),
    ),
  );
});

const mountWebRoute = Effect.fnUntraced(function* <E, R>(
  router: HttpRouter.HttpRouter,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  config: HttpConfigValues,
  trial: string,
  resolveDeps: (config: HttpConfigValues) => Effect.Effect<WebRoutesDeps, E, R>,
) {
  const { webDir, appOrigin } = config;
  if (Option.isNone(webDir) || !(yield* isPathType(fs, webDir.value, "Directory"))) return;
  const ssrRenderer = yield* loadSsrRenderer(fs, path, webDir.value);
  const { mobileStorage, ssrDeps } = yield* resolveDeps(config);
  yield* router.add(
    "GET",
    "/*",
    webHandler(fs, path, webDir.value, appOrigin, trial, mobileStorage, ssrRenderer, ssrDeps),
  );
});

/** Registers optional PWA (`/app/*`) and Web (`/*`) static mounts with explicit web/SSR deps. */
export const makeStaticRoutesLayer = <E, R>(
  resolveDeps: (config: HttpConfigValues) => Effect.Effect<WebRoutesDeps, E, R>,
) =>
  HttpRouter.use(
    Effect.fn("mountStaticRoutes")(function* (router: HttpRouter.HttpRouter) {
      const config = yield* HttpConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rawTokens = yield* Config.String("WEBMCP_ORIGIN_TRIAL_TOKENS").pipe(
        Config.withDefault(""),
      );
      const trial = originTrialTokens(rawTokens);
      yield* mountPwaRoute(router, fs, path, config.pwaDir, trial);
      yield* mountWebRoute(router, fs, path, config, trial, resolveDeps);
    }),
  ).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]));

/** Registers optional PWA (`/app/*`) and static Web (`/*`) mounts without SSR/mobile services. */
export const StaticRoutesLive = makeStaticRoutesLayer((config) =>
  Effect.succeed({ mobileStorage: Option.none(), ssrDeps: emptySsrDeps(config) }),
);

/**
 * Registers PWA (`/app/*`) and SSR-backed Web (`/*`) routes with explicit runtime dependencies
 * (`MobileStorage`, `AuthServer`, `Workspaces`, `SqlClient`, `PublicShareLinks`, `RateLimiter`,
 * `Analytics`), composed at the application root (`apps/server/src/app.ts`).
 */
export const SsrRoutesLive = makeStaticRoutesLayer(
  Effect.fn("resolveSsrRoutesDeps")(function* (config: HttpConfigValues) {
    const mobileStorage = yield* MobileStorage;
    const ssrDeps = yield* loadSsrDeps(config);
    return { mobileStorage: Option.some(mobileStorage), ssrDeps };
  }),
);
