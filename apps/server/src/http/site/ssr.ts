import type { ReleaseInfo } from "@kvitbit/api-contract";
import { type Caller, UserId, type WorkspaceSummary } from "@kvitbit/domain";
import { type Locale, PublicShareLinks, Workspaces } from "@kvitbit/domain/contract";
import * as Clock from "effect/Clock";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Headers from "effect/http/Headers";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { PrincipalResolver, type PrincipalResolverService } from "../../auth/PrincipalResolver";
import { Analytics } from "../../runtime/analytics";
import { RateLimiter } from "../edge/RateLimiter";
import { acceptLanguageLocale, type ClientIpConfig } from "../edge/request";
import { canSubmitFeedback, type FeedbackConfig } from "../feedback/access";
import { preloadSsrPageData, type SsrInitialPageData, type SsrPreloadDeps } from "./ssrPreload";

export class SsrError extends Schema.TaggedError<SsrError, { readonly brand: unique symbol }>()(
  "SsrError",
  Schema.Struct({ cause: Schema.Unknown }),
) {}

export type SsrSessionState =
  | { readonly _tag: "Unknown" }
  | { readonly _tag: "Anonymous" }
  | {
      readonly _tag: "SignedIn";
      readonly user: {
        readonly id: string;
        readonly email: string;
        readonly name: string;
        readonly emailVerified: boolean;
        readonly feedbackEnabled?: boolean;
      };
      readonly workspaces: ReadonlyArray<WorkspaceSummary>;
      /** Signed in with "This is a shared device"; absent reads as false. */
      readonly sharedDevice?: boolean;
    };

export interface SsrRenderInput {
  readonly path: string;
  readonly today: string;
  readonly cookieHeader?: string | undefined;
  readonly acceptLanguage?: string | undefined;
  readonly session: SsrSessionState;
  readonly initialData?: SsrInitialPageData | null | undefined;
}

export interface SsrRenderResult {
  readonly html: string;
  readonly head: string;
  readonly hydration: string;
  readonly locale: string;
  readonly style: string;
}

export type SsrRenderer = (input: SsrRenderInput) => Effect.Effect<SsrRenderResult, SsrError>;

export interface SsrSessionDeps {
  readonly principalResolver: Option.Option<PrincipalResolverService>;
  readonly workspaces: Option.Option<Context.Service.Shape<typeof Workspaces>>;
  readonly sql: Option.Option<SqlClient.SqlClient>;
  readonly feedback: FeedbackConfig | undefined;
  readonly preload?: SsrPreloadDeps | undefined;
}

const SSR_TIMEOUT = Duration.millis(2000);
const htmlTagPattern = /<html\b[^>]*>/i;
const titleTagPattern = /<title\b[^>]*>[\s\S]*?<\/title\s*>/i;
const headEndPattern = /<\/head\s*>/i;
const rootDivPattern = /<div\s+id=["']root["']\s*><\/div>/i;
const escapeReplacement = Str.replaceAll("$", "$$$$");

const isFile = (fs: FileSystem.FileSystem, filePath: string) =>
  fs.stat(filePath).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.catch((error) =>
      Effect.logDebug("SSR entry is not readable", error).pipe(Effect.as(false)),
    ),
  );

const ssrCandidates = (path: Path.Path, webDir: string): ReadonlyArray<string> => [
  path.resolve(webDir, "../web-ssr/entry-server.js"),
  path.resolve(webDir, "../dist-ssr/entry-server.js"),
];

const SsrRenderResultSchema = Schema.Struct({
  html: Schema.String,
  head: Schema.String,
  hydration: Schema.String,
  locale: Schema.String,
  style: Schema.String,
});
const decodeSsrResult = Schema.decodeUnknownEffect(SsrRenderResultSchema);

const SsrModuleSchema = Schema.Struct({
  renderSsr: Schema.Unknown,
});
type SsrModule = typeof SsrModuleSchema.Type;
const decodeSsrModule = Schema.decodeUnknownOption(SsrModuleSchema);

const wrapSsrModule = (mod: SsrModule): Option.Option<SsrRenderer> => {
  if (!Predicate.isFunction(mod.renderSsr)) return Option.none();
  const renderFn = mod.renderSsr;
  const renderer: SsrRenderer = (input) =>
    Effect.tryPromise({
      try: () => renderFn(input),
      catch: (cause) => SsrError.make({ cause }),
    }).pipe(
      Effect.flatMap((raw) =>
        decodeSsrResult(raw).pipe(Effect.mapError((cause) => SsrError.make({ cause }))),
      ),
    );
  return Option.some(renderer);
};

const loadSsrCandidate = Effect.fn("loadSsrCandidate")(function* (
  fs: FileSystem.FileSystem,
  candidate: string,
): Effect.fn.Return<Option.Option<SsrRenderer>> {
  if (!(yield* isFile(fs, candidate))) return Option.none();
  const loaded = yield* Effect.tryPromise({
    try: () => import(candidate),
    catch: (cause) => SsrError.make({ cause }),
  }).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Failed to load web SSR bundle; falling back to SPA", {
        candidate,
        cause,
      }),
    ),
    Effect.option,
  );
  return Option.flatMap(loaded, decodeSsrModule).pipe(Option.flatMap(wrapSsrModule));
});

/** Empty SSR deps for static-only mounts without session or preload services. */
export const emptySsrDeps = (config: {
  readonly feedback?: FeedbackConfig | undefined;
}): SsrSessionDeps => ({
  principalResolver: Option.none(),
  workspaces: Option.none(),
  sql: Option.none(),
  feedback: config.feedback,
});

/** Loads all required runtime services for live SSR session resolution and data preloading. */
export const loadSsrDeps = Effect.fn("loadSsrDeps")(function* (
  config: ClientIpConfig & {
    readonly feedback?: FeedbackConfig | undefined;
    readonly visitorSecret: Redacted.Redacted<string>;
  },
) {
  const workspaces = yield* Workspaces;
  const principalResolver = yield* PrincipalResolver;
  const sql = yield* SqlClient.SqlClient;
  const shareLinks = yield* PublicShareLinks;
  const limiter = yield* RateLimiter;
  const analytics = yield* Analytics;
  return {
    principalResolver: Option.some(principalResolver),
    workspaces: Option.some(workspaces),
    sql: Option.some(sql),
    feedback: config.feedback,
    preload: {
      shareLinks: Option.some(shareLinks),
      workspaces: Option.some(workspaces),
      limiter: Option.some(limiter),
      analytics: Option.some(analytics),
      trustedProxyHops: config.trustedProxyHops,
      edge: config.edge,
      visitorSecret: config.visitorSecret,
    },
  } satisfies SsrSessionDeps;
});

/** Loads the compiled Vite SSR entry sibling to `webDir`, if present. */
export const loadSsrRenderer = Effect.fn("loadSsrRenderer")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  webDir: string,
): Effect.fn.Return<Option.Option<SsrRenderer>> {
  for (const candidate of ssrCandidates(path, webDir)) {
    const renderer = yield* loadSsrCandidate(fs, candidate);
    if (Option.isSome(renderer)) return renderer;
  }
  return Option.none();
});

const buildSignedInState = Effect.fn("buildSsrSignedInState")(function* (
  user: {
    readonly id: string;
    readonly email: string;
    readonly name?: string | null | undefined;
    readonly emailVerified?: boolean | undefined;
  },
  workspaces: Context.Service.Shape<typeof Workspaces>,
  sql: SqlClient.SqlClient,
  feedback: FeedbackConfig | undefined,
  locale: Locale,
  sharedDevice: boolean,
): Effect.fn.Return<SsrSessionState> {
  // `listMine` ignores `caller.locale`, so SSR skips the `user_preferences.locale` lookup.
  const caller: Caller = {
    _tag: "Account",
    userId: UserId.make(user.id),
    email: user.email,
    channel: "web",
    locale,
  };
  const list = yield* workspaces.listMine(caller).pipe(Effect.option);
  if (Option.isNone(list)) return { _tag: "Unknown" };
  const feedbackEnabled = yield* canSubmitFeedback(sql, feedback, {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified ?? false,
  }).pipe(Effect.orElseSucceed(() => false));
  return {
    _tag: "SignedIn",
    user: {
      id: user.id,
      email: user.email,
      name: user.name ?? user.email,
      emailVerified: user.emailVerified ?? false,
      feedbackEnabled: feedbackEnabled && user.emailVerified === true,
    },
    workspaces: list.value,
    sharedDevice,
  };
});

/** Resolves the viewer's session cookie and workspaces in-process for SSR via `PrincipalResolver`. */
export const resolveSsrSession = Effect.fn("resolveSsrSession")(function* (
  cookieHeader: string | undefined,
  deps: SsrSessionDeps,
  acceptLanguage: string | undefined,
): Effect.fn.Return<SsrSessionState> {
  if (cookieHeader === undefined || Str.trim(cookieHeader) === "") {
    return { _tag: "Anonymous" };
  }
  if (
    Option.isNone(deps.principalResolver) ||
    Option.isNone(deps.workspaces) ||
    Option.isNone(deps.sql)
  ) {
    return { _tag: "Unknown" };
  }
  const resolver = deps.principalResolver.value;
  const sql = deps.sql.value;
  const resolved = yield* resolver.fromSessionCookie(cookieHeader).pipe(Effect.result);
  if (resolved._tag === "Failure") return { _tag: "Unknown" };
  if (Option.isNone(resolved.success)) return { _tag: "Anonymous" };
  const identity = resolved.success.value;
  return yield* buildSignedInState(
    {
      id: identity.userId,
      email: identity.email,
      name: identity.name,
      emailVerified: identity.emailVerified,
    },
    deps.workspaces.value,
    sql,
    deps.feedback,
    acceptLanguageLocale(acceptLanguage) ?? "cs",
    identity.sharedDevice,
  );
});

/** Splices server-rendered markup, head tags, and `#kb-state` into `index.html`. */
export const spliceSsrHtml: {
  (rendered: SsrRenderResult): (templateHtml: string) => string;
  (templateHtml: string, rendered: SsrRenderResult): string;
} = Fn.dual(2, (templateHtml: string, rendered: SsrRenderResult): string => {
  const escapedState = Str.replaceAll("<", "\\u003c")(rendered.hydration);
  let html = Str.replace(
    htmlTagPattern,
    escapeReplacement(`<html lang="${rendered.locale}" data-style="${rendered.style}">`),
  )(templateHtml);
  if (rendered.head !== "") {
    html = titleTagPattern.test(html)
      ? Str.replace(titleTagPattern, escapeReplacement(rendered.head))(html)
      : Str.replace(headEndPattern, escapeReplacement(`${rendered.head}\n</head>`))(html);
  }
  const rootReplacement = `<div id="root">${rendered.html}</div>\n    <script type="application/json" id="kb-state">${escapedState}</script>`;
  return Str.replace(rootDivPattern, escapeReplacement(rootReplacement))(html);
});

const fallbackInitialData = (androidRelease: ReleaseInfo | null | undefined) =>
  androidRelease === undefined
    ? undefined
    : ({ _tag: "AndroidRelease", release: androidRelease } as const);

/** Runs the SSR renderer with a timeout and falls back to `templateHtml` on any error. */
export const renderSsrIntoTemplate = Effect.fn("renderSsrIntoTemplate")(function* (
  renderer: Option.Option<SsrRenderer>,
  templateHtml: string,
  request: HttpServerRequest.HttpServerRequest,
  deps: SsrSessionDeps,
  androidRelease?: ReleaseInfo | null | undefined,
): Effect.fn.Return<{ readonly html: string; readonly personalized: boolean }> {
  const cookieHeader = Option.getOrUndefined(Headers.get(request.headers, "cookie"));
  const personalized = cookieHeader !== undefined && Str.trim(cookieHeader) !== "";
  if (Option.isNone(renderer)) return { html: templateHtml, personalized };

  const acceptLanguage = Option.getOrUndefined(Headers.get(request.headers, "accept-language"));
  const session = yield* resolveSsrSession(cookieHeader, deps, acceptLanguage);
  const now = yield* Clock.currentTimeMillis;
  const today = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(now));
  const url = new URL(request.url, "http://localhost");
  const path = url.pathname + url.search;
  const signedInUserId = session._tag === "SignedIn" ? session.user.id : undefined;
  const initialData =
    deps.preload === undefined
      ? fallbackInitialData(androidRelease)
      : yield* preloadSsrPageData(
          url.pathname,
          today,
          signedInUserId,
          request,
          deps.preload,
          androidRelease,
        );

  const rendered = yield* renderer
    .value({ path, today, cookieHeader, acceptLanguage, session, initialData })
    .pipe(
      Effect.timeoutOption(SSR_TIMEOUT),
      Effect.catch((cause) =>
        Effect.logWarning("Web SSR render failed; falling back to SPA", { path, cause }).pipe(
          Effect.as(Option.none<SsrRenderResult>()),
        ),
      ),
    );
  if (Option.isNone(rendered)) return { html: templateHtml, personalized };
  return { html: spliceSsrHtml(templateHtml, rendered.value), personalized };
});
