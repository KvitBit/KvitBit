/**
 * The page seam to server data (ADR-0014 guarding layer 1). Pages reach the server only through
 * `LocalStore`: cached reads (`cachedList`, `cachedGet`), queued writes (`queuedWrite`), the
 * online-only typed client (`request`) and same-origin requests outside the contract (`site`).
 * Every helper turns failures into a Schema-typed `Failure`, so Commands never fail. This module
 * must not import the transport at runtime: pages import it (import-reachability test).
 */

import { ALTCHA_HEADER, RateLimited, Unauthorized } from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import {
  type CachedCollection,
  type GetRequest,
  type GettableCollection,
  type IntentKind,
  type ListRequest,
  type ListValue,
  LocalStore,
  type LocalStoreService,
  type LookupKind,
  type LookupRequest,
  type LookupValue,
  type OnlineClient,
  type OutboxScope,
  type ReadSource,
  type RecordValue,
  retainsStaleConflict,
  type SiteRequest,
  type SiteResponse,
  type WriteInput,
  type WriteValue,
  type Written,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type PendingEdit, pendingEdit, pendingEdits } from "./pending";
import type { ViewerPreferences } from "./viewer-preferences";

const TextSchema = Schema.Struct({
  key: Schema.String,
  params: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite])),
  ),
});

const FAILURE_TAGS = [
  "NotFound",
  "Forbidden",
  "Invalid",
  "Conflict",
  "Unavailable",
  "Unauthorized",
  "PreconditionFailed",
  "PreconditionRequired",
  "RateLimited",
  "PayloadTooLarge",
  "InvalidBotProof",
  "OriginRejected",
  "Offline",
  "PendingSync",
  "Timeout",
  "Cancelled",
  "Unexpected",
] as const satisfies ReadonlyArray<Api.UiError["_tag"]>;

export const FailureTag = Schema.Literals([...FAILURE_TAGS, "StorageUnavailable"]);
export type FailureTag = typeof FailureTag.Type;

/** What a screen needs to show a failed request (from ui-port `describeError`). */
export const Failure = Schema.Struct({
  tag: FailureTag,
  surface: Schema.Literals(["fields", "inline", "banner", "page", "session", "silent"]),
  text: TextSchema,
  issues: Schema.Array(Schema.Struct({ path: Schema.String, text: TextSchema })),
  retryable: Schema.Boolean,
  staleRevision: Schema.Boolean,
  freshBotProof: Schema.Boolean,
  requestId: Schema.NullOr(Schema.String),
  delivery: Schema.optionalKey(Api.DeliveryObservationSchema),
});
export type Failure = typeof Failure.Type;

export const failureOf = (error: Api.UiError): Failure => {
  const v = Api.describeError(error);
  return {
    tag: error._tag,
    surface: v.surface,
    text: v.text,
    issues: Arr.map(v.issues, (i) => ({
      path: Arr.join(Arr.map(i.path, String), "."),
      text: i.text,
    })),
    retryable: v.retryable,
    staleRevision: v.staleRevision,
    freshBotProof: v.freshBotProof,
    requestId: v.requestId,
    delivery: Api.deliveryObservationOf(error),
  };
};

export const failureFromUnknown = Fn.flow(Api.toUiError, failureOf);

/** Everything a page operation may require. Shell services live in `shell-commands.ts`. */
export type PageServices = LocalStore | ViewerPreferences;

/** The typed client a page may use (store-owned endpoints removed). */
export type Client = OnlineClient;

const fetchConfig = (client: Client) => client.config.getConfig();
type ConfigCall = ReturnType<typeof fetchConfig>;
type ConfigEffect = Effect.Effect<
  Effect.Success<ConfigCall>,
  Effect.Error<ConfigCall> | Api.UiError
>;

export class StartupConfig extends Context.Service<StartupConfig, ConfigEffect>()(
  "@kvitbit/web/app/api/StartupConfig",
) {
  static readonly layer = LocalStore.pipe(
    Effect.flatMap((store) => Effect.cached(store.online(fetchConfig))),
    Layer.effect(this),
  );
}

export interface RecoveryLockService {
  readonly withLock: <A>(
    name: string,
    effect: Effect.Effect<A>,
    unavailable: Effect.Effect<A>,
  ) => Effect.Effect<A>;
}

/** Optional cross-tab exclusive lock backed by browser Web Locks in `apps/web/src/local`. */
export class RecoveryLocks extends Context.Service<RecoveryLocks, RecoveryLockService>()(
  "@kvitbit/web/app/api/RecoveryLocks",
) {}

/** Browser analytics, the landing page and sign-in share the startup config request. */
export const getPublicConfig = (client: Client) =>
  StartupConfig.pipe(
    Effect.serviceOption,
    Effect.flatMap(Option.getOrElse(() => fetchConfig(client))),
  );

const settleImpl = <A, E, M, R extends PageServices = LocalStore>(
  effect: Effect.Effect<A, E, R>,
  onSuccess: (a: A) => M,
  onFailure: (f: Failure) => M,
): Effect.Effect<M, never, R> =>
  effect.pipe(
    Effect.map(onSuccess),
    Effect.catchCause((cause) => cause.pipe(Api.fromCause, failureOf, onFailure, Effect.succeed)),
  );

/**
 * Any page operation (`Effect<A, E, PageServices>`) as a never-failing Effect, the same way
 * `request` settles a single call.
 */
export const settle: {
  <A, M>(
    onSuccess: (a: A) => M,
    onFailure: (f: Failure) => M,
  ): <E, R extends PageServices = LocalStore>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<M, never, R>;
  <A, E, M, R extends PageServices = LocalStore>(
    effect: Effect.Effect<A, E, R>,
    onSuccess: (a: A) => M,
    onFailure: (f: Failure) => M,
  ): Effect.Effect<M, never, R>;
} = Fn.dual(3, settleImpl);

/**
 * One online-only API call as a never-failing Effect: `onSuccess` and `onFailure` build the
 * result Message. Runs through `LocalStore.online`, which refuses a write on an aggregate with
 * queued edits (`PendingSync`, rendered as any other failure).
 */
const requestImpl = <A, E, M>(
  call: (client: Client) => Effect.Effect<A, E>,
  onSuccess: (a: A) => M,
  onFailure: (f: Failure) => M,
): Effect.Effect<M, never, LocalStore> =>
  LocalStore.pipe(
    Effect.flatMap((store) => store.online(call)),
    settle(onSuccess, onFailure),
  );

export const request: {
  <A, E, M>(
    onSuccess: (a: A) => M,
    onFailure: (f: Failure) => M,
  ): (call: (client: Client) => Effect.Effect<A, E>) => Effect.Effect<M, never, LocalStore>;
  <A, E, M>(
    call: (client: Client) => Effect.Effect<A, E>,
    onSuccess: (a: A) => M,
    onFailure: (f: Failure) => M,
  ): Effect.Effect<M, never, LocalStore>;
} = Fn.dual(3, requestImpl);

/** A synchronized settings or editor lookup that fails with the page's typed failure. */
export const lookupStrict = <K extends LookupKind>(
  read: LookupRequest<K>,
): Effect.Effect<LookupValue<K>, Failure, LocalStore> =>
  LocalStore.pipe(
    Effect.flatMap((store) => store.lookup(read)),
    Effect.mapError(failureOf),
  );

/** How a cached read was answered, and the queued edits to show over it. */
export interface ReadMeta {
  readonly stale?: boolean;
  readonly source: ReadSource;
  readonly nextLocalOffset?: number | null;
  readonly pending: ReadonlyArray<PendingEdit>;
}

const cachedListImpl = <C extends CachedCollection, M>(
  read: ListRequest<C>,
  onSuccess: (value: ListValue<C>, meta: ReadMeta) => M,
  onFailure: (f: Failure) => M,
): Effect.Effect<M, never, LocalStore> =>
  LocalStore.pipe(
    Effect.flatMap((store) => store.list(read)),
    settle(
      (listed) =>
        onSuccess(listed.value, {
          source: listed.source,
          stale: listed.stale === true,
          nextLocalOffset: listed.nextLocalOffset ?? null,
          pending: pendingEdits(listed.pending),
        }),
      onFailure,
    ),
  );

/** A cache-first collection read. Cached values return immediately and revalidate in the background. */
export const cachedList: {
  <C extends CachedCollection, M>(
    onSuccess: (value: ListValue<C>, meta: ReadMeta) => M,
    onFailure: (f: Failure) => M,
  ): (read: ListRequest<C>) => Effect.Effect<M, never, LocalStore>;
  <C extends CachedCollection, M>(
    read: ListRequest<C>,
    onSuccess: (value: ListValue<C>, meta: ReadMeta) => M,
    onFailure: (f: Failure) => M,
  ): Effect.Effect<M, never, LocalStore>;
} = Fn.dual(3, cachedListImpl);

const cachedGetImpl = <C extends GettableCollection, M>(
  read: GetRequest<C>,
  onSuccess: (value: RecordValue<C>, meta: ReadMeta) => M,
  onFailure: (f: Failure) => M,
): Effect.Effect<M, never, LocalStore> =>
  LocalStore.pipe(
    Effect.flatMap((store) => store.get(read)),
    settle(
      (got) => onSuccess(got.value, { source: got.source, pending: pendingEdits(got.pending) }),
      onFailure,
    ),
  );

/** A cache-first record read. Cached values return immediately and revalidate in the background. */
export const cachedGet: {
  <C extends GettableCollection, M>(
    onSuccess: (value: RecordValue<C>, meta: ReadMeta) => M,
    onFailure: (f: Failure) => M,
  ): (read: GetRequest<C>) => Effect.Effect<M, never, LocalStore>;
  <C extends GettableCollection, M>(
    read: GetRequest<C>,
    onSuccess: (value: RecordValue<C>, meta: ReadMeta) => M,
    onFailure: (f: Failure) => M,
  ): Effect.Effect<M, never, LocalStore>;
} = Fn.dual(3, cachedGetImpl);

export interface WriteHandlers<K extends IntentKind, M> {
  /** The server confirmed the write (today's success). */
  readonly confirmed: (value: WriteValue<K>) => M;
  /** Offline or busy: the edit is queued and shows as pending until it drains. */
  readonly queued: (edit: PendingEdit) => M;
  /** The server refused it or its revision is stale (today's failure); the input stays. */
  readonly failed: (f: Failure) => M;
}

/**
 * A write the server answered with a refusal or a 412 while the user is on the form: the page
 * keeps its input. Editors with conflict recovery also retain the stale outbox row.
 */
const withdrawn = <K extends IntentKind>(
  store: LocalStoreService,
  written: Written<K>,
): Effect.Effect<Written<K>> => {
  if (written._tag !== "Stale" && written._tag !== "Rejected") return Effect.succeed(written);
  if (retainsStaleConflict(written)) return Effect.succeed(written);
  const intent = written.intent;
  if (intent === null) return Effect.succeed(written);
  const scope: OutboxScope =
    intent.scope._tag === "Account"
      ? { _tag: "Account" }
      : { _tag: "Workspace", workspaceId: WorkspaceId.make(intent.scope.workspaceId) };
  return store.discard(scope, intent.id, intent.requestKey).pipe(Effect.ignore, Effect.as(written));
};

const dispatchWritten = <K extends IntentKind, M>(
  written: Written<K>,
  on: WriteHandlers<K, M>,
): M => {
  if (written._tag === "Confirmed") return on.confirmed(written.value);
  if (written._tag === "Queued") return on.queued(pendingEdit(written.intent));
  return on.failed(failureOf(written.error));
};

const queuedWriteImpl = <K extends IntentKind, M>(
  kind: K,
  input: WriteInput<K>,
  on: WriteHandlers<K, M>,
): Effect.Effect<M, never, LocalStore> =>
  Effect.flatMap(LocalStore, (store) =>
    Effect.flatMap(store.write(kind, input), (written) => withdrawn(store, written)),
  ).pipe(
    Effect.map((written): M => dispatchWritten(written, on)),
    Effect.catchCause((cause) => cause.pipe(Api.fromCause, failureOf, on.failed, Effect.succeed)),
  );

/** An offline-safe write (`LocalStore.write`, ADR-0014 "What may be written offline"). */
export const queuedWrite: {
  <K extends IntentKind, M>(
    input: WriteInput<K>,
    on: WriteHandlers<K, M>,
  ): (kind: K) => Effect.Effect<M, never, LocalStore>;
  <K extends IntentKind, M>(
    kind: K,
    input: WriteInput<K>,
    on: WriteHandlers<K, M>,
  ): Effect.Effect<M, never, LocalStore>;
} = Fn.dual(3, queuedWriteImpl);

/** A same-origin request outside the typed contract (`LocalStore.site`); online only. */
export const site = Effect.fn("site")(function* (siteRequest: SiteRequest) {
  const store = yield* LocalStore;
  return yield* store.site(siteRequest);
});

const isOk = (response: SiteResponse) => response.status >= 200 && response.status < 300;

/** `site`, failing with `Unexpected` (carrying the status) on a non-2xx response. */
export const siteOk = (siteRequest: SiteRequest) =>
  site(siteRequest).pipe(
    Effect.filterOrFail(isOk, (response) => Api.UiError.unexpected(response.status)),
  );

const decoder = new TextDecoder();
export const responseText = (response: SiteResponse): string => decoder.decode(response.body);

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

/** The response body as JSON, or `null` when the server did not send JSON. */
export const responseJson = (response: SiteResponse) =>
  Option.exists(Rec.get(response.headers, "content-type"), Str.includes("json"))
    ? decodeJson(responseText(response))
    : Effect.succeed(null);

class AuthResponseError extends Schema.TaggedError<
  AuthResponseError,
  { readonly brand: unique symbol }
>()("AuthResponseError", {
  status: Schema.Int,
  json: Schema.Json,
}) {}

/** Marks a sign-in start from a shared device; the server then keeps no session past the browser. */
export const SHARED_DEVICE_HEADER = "x-kvitbit-shared-device";

interface AuthRequest {
  readonly method?: "GET" | "POST";
  readonly body?: Schema.Json;
  readonly altchaHeader?: string | undefined;
  /** Sends `SHARED_DEVICE_HEADER`; only sign-in starts set it. */
  readonly sharedDevice?: boolean | undefined;
}

const authHeaders = (init: AuthRequest): Record<string, string> => {
  const headers: Record<string, string> = {};
  if (init.altchaHeader !== undefined) headers[ALTCHA_HEADER] = init.altchaHeader;
  if (init.sharedDevice === true) headers[SHARED_DEVICE_HEADER] = "1";
  return headers;
};

interface AuthCall extends AuthRequest {
  readonly path: `/${string}`;
}

const SESSION_CACHE_TTL_MS = 30_000;
const DEFAULT_RATE_LIMIT_RETRY_SECONDS = 60;

const parseRetrySeconds = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : undefined;
};

const RetryAfterBody = Schema.Struct({
  retryAfterSeconds: Schema.optionalKey(Schema.Finite),
  retryAfter: Schema.optionalKey(Schema.Finite),
});
const decodeRetryAfterBody = Schema.decodeUnknownOption(RetryAfterBody);

const retryAfterFromJson = (json: Schema.Json): number | undefined =>
  decodeRetryAfterBody(json).pipe(
    Option.flatMap((body) => {
      const candidate = body.retryAfterSeconds ?? body.retryAfter;
      return candidate !== undefined && candidate > 0
        ? Option.some(Math.ceil(candidate))
        : Option.none();
    }),
    Option.getOrUndefined,
  );

const retryAfterOf = (response: SiteResponse, json: Schema.Json): number =>
  parseRetrySeconds(Rec.get(response.headers, "retry-after").pipe(Option.getOrUndefined)) ??
  parseRetrySeconds(Rec.get(response.headers, "x-retry-after").pipe(Option.getOrUndefined)) ??
  retryAfterFromJson(json) ??
  DEFAULT_RATE_LIMIT_RETRY_SECONDS;

const isSessionNotFresh = Schema.is(Schema.Struct({ code: Schema.Literal("SESSION_NOT_FRESH") }));
const isSessionExpired = Schema.is(Schema.Struct({ code: Schema.Literal("SESSION_EXPIRED") }));

const isReauthAuthError = (path: string, status: number, json: Schema.Json): boolean =>
  (status === 403 && isSessionNotFresh(json)) ||
  (status === 400 && path === "/delete-user" && isSessionExpired(json));

const executeAuthSite = Effect.fn("executeAuthSite")(function* (
  store: LocalStoreService,
  init: AuthCall,
) {
  const base: SiteRequest = {
    method: init.method ?? "GET",
    path: `/api/auth${init.path}`,
    headers: authHeaders(init),
  };
  const response = yield* store.site(
    init.body === undefined ? base : { ...base, body: { _tag: "Json", value: init.body } },
  );
  if (response.status === 429) {
    const json = yield* responseJson(response).pipe(Effect.orElseSucceed(() => null));
    return yield* RateLimited.make({ retryAfterSeconds: retryAfterOf(response, json) });
  }
  const json = yield* responseJson(response);
  if (isReauthAuthError(init.path, response.status, json)) {
    return yield* Unauthorized.make({ reason: "reauthentication_required" });
  }
  if (!isOk(response)) return yield* AuthResponseError.make({ status: response.status, json });
  return json;
});

const sessionCaches = new WeakMap<LocalStoreService, ReturnType<typeof executeAuthSite>>();

export const invalidateSessionCache = Effect.map(LocalStore, (store) => {
  sessionCaches.delete(store);
});

const changesSession = (init: AuthCall) =>
  init.method === "POST" ||
  Str.startsWith("/magic-link/verify?")(init.path) ||
  Str.startsWith("/verify-email?")(init.path);

const fetchCachedGetSession = Effect.fn("fetchCachedGetSession")(function* (
  store: LocalStoreService,
  init: AuthCall,
) {
  const existing = sessionCaches.get(store);
  if (existing !== undefined) return yield* existing;
  const cached = yield* Effect.cachedWithTTL(executeAuthSite(store, init), (exit) =>
    Exit.isSuccess(exit) ? SESSION_CACHE_TTL_MS : 0,
  );
  sessionCaches.set(store, cached);
  return yield* cached;
});

/** A Better Auth route under `/api/auth`; fails `RateLimited` on 429 and `AuthResponseError` on other non-2xx. */
export const sendAuthRequest = Effect.fn("sendAuthRequest")(function* (init: AuthCall) {
  const store = yield* LocalStore;
  const method = init.method ?? "GET";
  if (method === "GET" && init.path === "/get-session") {
    return yield* fetchCachedGetSession(store, init);
  }
  if (changesSession(init)) {
    // Detach reads begun both before and during the mutation, even if they finish later.
    sessionCaches.delete(store);
    return yield* executeAuthSite(store, init).pipe(
      Effect.ensuring(Effect.sync(() => sessionCaches.delete(store))),
    );
  }
  return yield* executeAuthSite(store, init);
});

const isUnverifiedEmail = Schema.is(Schema.Struct({ code: Schema.Literal("EMAIL_NOT_VERIFIED") }));

/** Same-origin JSON call outside the typed contract (Better Auth routes under /api/auth). */
const authFetchImpl = <M, F = M>(
  path: `/${string}`,
  init: AuthRequest,
  onSuccess: (json: Schema.Json) => M,
  onFailure: (failure: Failure) => F,
): Effect.Effect<M | F, never, LocalStore> =>
  sendAuthRequest({ ...init, path }).pipe(
    Effect.match({
      onSuccess,
      onFailure: (error) =>
        onFailure(
          path === "/sign-in/email" &&
            error._tag === "AuthResponseError" &&
            error.status === 403 &&
            isUnverifiedEmail(error.json)
            ? failureOf({
                _tag: "Invalid",
                issues: [{ code: "auth.email_not_verified", path: ["email"] }],
              })
            : failureFromUnknown(error),
        ),
    }),
  );

export const authFetch: {
  <M, F = M>(
    init: AuthRequest,
    onSuccess: (json: Schema.Json) => M,
    onFailure: (failure: Failure) => F,
  ): (path: `/${string}`) => Effect.Effect<M | F, never, LocalStore>;
  <M, F = M>(
    path: `/${string}`,
    init: AuthRequest,
    onSuccess: (json: Schema.Json) => M,
    onFailure: (failure: Failure) => F,
  ): Effect.Effect<M | F, never, LocalStore>;
} = Fn.dual(4, authFetchImpl);
