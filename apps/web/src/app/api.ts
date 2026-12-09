/**
 * The page seam to server data (ADR-0014 guarding layer 1). Pages reach the server only through
 * `LocalStore`: cached reads (`cachedList`, `cachedGet`), queued writes (`queuedWrite`), the
 * online-only typed client (`request`) and same-origin requests outside the contract (`site`).
 * Every helper turns failures into a Schema-typed `Failure`, so Commands never fail. This module
 * must not import the transport at runtime: pages import it (import-reachability test).
 */

import { ALTCHA_HEADER, RateLimited } from "@kvitbit/api-contract";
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
  type LocalStoreShape,
  type OnlineClient,
  type OutboxScope,
  type ReadSource,
  type RecordValue,
  type SiteRequest,
  type SiteResponse,
  type WriteInput,
  type WriteValue,
  type Written,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type PendingEdit, pendingEdit, pendingEdits } from "./pending";

const TextSchema = Schema.Struct({
  key: Schema.String,
  params: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite])),
  ),
});

/** What a screen needs to show a failed request (from ui-port `describeError`). */
export const Failure = Schema.Struct({
  tag: Schema.String,
  surface: Schema.Literals(["fields", "inline", "banner", "page", "session", "silent"]),
  text: TextSchema,
  issues: Schema.Array(Schema.Struct({ path: Schema.String, text: TextSchema })),
  retryable: Schema.Boolean,
  staleRevision: Schema.Boolean,
  freshBotProof: Schema.Boolean,
  requestId: Schema.NullOr(Schema.String),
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
  };
};

export const failureFromUnknown = Fn.flow(Api.toUiError, failureOf);

/** Everything a page operation may require. Shell services live in `shell-commands.ts`. */
export type PageServices = LocalStore;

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
  static readonly layer = Layer.effect(this)(
    Effect.flatMap(LocalStore, (store) => Effect.cached(store.online(fetchConfig))),
  );
}

/** Browser analytics, the landing page and sign-in share the startup config request. */
export const getPublicConfig = (client: Client) =>
  Effect.flatMap(
    Effect.serviceOption(StartupConfig),
    Option.getOrElse(() => fetchConfig(client)),
  );

const settleImpl = <A, E, M>(
  effect: Effect.Effect<A, E, PageServices>,
  onSuccess: (a: A) => M,
  onFailure: (f: Failure) => M,
): Effect.Effect<M, never, PageServices> =>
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
  ): <E>(effect: Effect.Effect<A, E, PageServices>) => Effect.Effect<M, never, PageServices>;
  <A, E, M>(
    effect: Effect.Effect<A, E, PageServices>,
    onSuccess: (a: A) => M,
    onFailure: (f: Failure) => M,
  ): Effect.Effect<M, never, PageServices>;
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
): Effect.Effect<M, never, PageServices> =>
  settle(
    Effect.flatMap(LocalStore, (store) => store.online(call)),
    onSuccess,
    onFailure,
  );

export const request: {
  <A, E, M>(
    onSuccess: (a: A) => M,
    onFailure: (f: Failure) => M,
  ): (call: (client: Client) => Effect.Effect<A, E>) => Effect.Effect<M, never, PageServices>;
  <A, E, M>(
    call: (client: Client) => Effect.Effect<A, E>,
    onSuccess: (a: A) => M,
    onFailure: (f: Failure) => M,
  ): Effect.Effect<M, never, PageServices>;
} = Fn.dual(3, requestImpl);

/** How a cached read was answered, and the queued edits to show over it. */
export interface ReadMeta {
  readonly source: ReadSource;
  readonly pending: ReadonlyArray<PendingEdit>;
}

const cachedListImpl = <C extends CachedCollection, M>(
  read: ListRequest<C>,
  onSuccess: (value: ListValue<C>, meta: ReadMeta) => M,
  onFailure: (f: Failure) => M,
): Effect.Effect<M, never, PageServices> =>
  settle(
    Effect.flatMap(LocalStore, (store) => store.list(read)),
    (listed) =>
      onSuccess(listed.value, { source: listed.source, pending: pendingEdits(listed.pending) }),
    onFailure,
  );

/** A cached collection read (`LocalStore.list`): served from the server, else the cache. */
export const cachedList: {
  <C extends CachedCollection, M>(
    onSuccess: (value: ListValue<C>, meta: ReadMeta) => M,
    onFailure: (f: Failure) => M,
  ): (read: ListRequest<C>) => Effect.Effect<M, never, PageServices>;
  <C extends CachedCollection, M>(
    read: ListRequest<C>,
    onSuccess: (value: ListValue<C>, meta: ReadMeta) => M,
    onFailure: (f: Failure) => M,
  ): Effect.Effect<M, never, PageServices>;
} = Fn.dual(3, cachedListImpl);

const cachedGetImpl = <C extends GettableCollection, M>(
  read: GetRequest<C>,
  onSuccess: (value: RecordValue<C>, meta: ReadMeta) => M,
  onFailure: (f: Failure) => M,
): Effect.Effect<M, never, PageServices> =>
  settle(
    Effect.flatMap(LocalStore, (store) => store.get(read)),
    (got) => onSuccess(got.value, { source: got.source, pending: pendingEdits(got.pending) }),
    onFailure,
  );

/** A cached record read (`LocalStore.get`). */
export const cachedGet: {
  <C extends GettableCollection, M>(
    onSuccess: (value: RecordValue<C>, meta: ReadMeta) => M,
    onFailure: (f: Failure) => M,
  ): (read: GetRequest<C>) => Effect.Effect<M, never, PageServices>;
  <C extends GettableCollection, M>(
    read: GetRequest<C>,
    onSuccess: (value: RecordValue<C>, meta: ReadMeta) => M,
    onFailure: (f: Failure) => M,
  ): Effect.Effect<M, never, PageServices>;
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
 * shows today's failure and keeps the input, so the intent leaves the outbox (ADR-0014: the
 * engine never withdraws one itself). A drained intent that fails later stays for the shell.
 */
const withdrawn = <K extends IntentKind>(
  store: LocalStoreShape,
  written: Written<K>,
): Effect.Effect<Written<K>> => {
  if (written._tag !== "Stale" && written._tag !== "Rejected") return Effect.succeed(written);
  const intent = written.intent;
  if (intent === null) return Effect.succeed(written);
  const scope: OutboxScope =
    intent.scope._tag === "Account"
      ? { _tag: "Account" }
      : { _tag: "Workspace", workspaceId: WorkspaceId.make(intent.scope.workspaceId) };
  return store.discard(scope, intent.id).pipe(Effect.ignore, Effect.as(written));
};

const queuedWriteImpl = <K extends IntentKind, M>(
  kind: K,
  input: WriteInput<K>,
  on: WriteHandlers<K, M>,
): Effect.Effect<M, never, PageServices> =>
  Effect.flatMap(LocalStore, (store) =>
    Effect.flatMap(store.write(kind, input), (written) => withdrawn(store, written)),
  ).pipe(
    Effect.map(
      (written): M =>
        written._tag === "Confirmed"
          ? on.confirmed(written.value)
          : written._tag === "Queued"
            ? on.queued(pendingEdit(written.intent))
            : on.failed(failureOf(written.error)),
    ),
    Effect.catchCause((cause) => cause.pipe(Api.fromCause, failureOf, on.failed, Effect.succeed)),
  );

/** An offline-safe write (`LocalStore.write`, ADR-0014 "What may be written offline"). */
export const queuedWrite: {
  <K extends IntentKind, M>(
    input: WriteInput<K>,
    on: WriteHandlers<K, M>,
  ): (kind: K) => Effect.Effect<M, never, PageServices>;
  <K extends IntentKind, M>(
    kind: K,
    input: WriteInput<K>,
    on: WriteHandlers<K, M>,
  ): Effect.Effect<M, never, PageServices>;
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

type AuthRequestError = AuthResponseError | RateLimited | Api.UiError | Schema.SchemaError;

interface GetSessionCache {
  cached: { readonly json: Schema.Json; readonly expiresAt: number } | null;
  inFlight: Deferred.Deferred<Schema.Json, AuthRequestError> | null;
}

const sessionCaches = new WeakMap<LocalStoreShape, GetSessionCache>();

const getSessionCache = (store: LocalStoreShape): GetSessionCache => {
  const existing = sessionCaches.get(store);
  if (existing !== undefined) return existing;
  const created: GetSessionCache = { cached: null, inFlight: null };
  sessionCaches.set(store, created);
  return created;
};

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

const executeAuthSite = Effect.fn("executeAuthSite")(function* (
  store: LocalStoreShape,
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
  const json = yield* responseJson(response);
  if (response.status === 429) {
    return yield* RateLimited.make({ retryAfterSeconds: retryAfterOf(response, json) });
  }
  if (!isOk(response)) return yield* AuthResponseError.make({ status: response.status, json });
  return json;
});

const fetchCachedGetSession = Effect.fn("fetchCachedGetSession")(function* (
  store: LocalStoreShape,
  init: AuthCall,
) {
  const cache = getSessionCache(store);
  const now = yield* Clock.currentTimeMillis;
  if (cache.cached !== null && now < cache.cached.expiresAt) return cache.cached.json;
  if (cache.inFlight !== null) return yield* Deferred.await(cache.inFlight);

  const deferred = yield* Deferred.make<Schema.Json, AuthRequestError>();
  cache.inFlight = deferred;
  const exit = yield* Effect.exit(executeAuthSite(store, init)).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        if (cache.inFlight === deferred) cache.inFlight = null;
      }),
    ),
  );
  if (Exit.isSuccess(exit)) {
    const doneAt = yield* Clock.currentTimeMillis;
    cache.cached = { json: exit.value, expiresAt: doneAt + SESSION_CACHE_TTL_MS };
  }
  yield* Deferred.done(deferred, exit);
  return yield* exit;
});

/** A Better Auth route under `/api/auth`; fails `RateLimited` on 429 and `AuthResponseError` on other non-2xx. */
export const sendAuthRequest = Effect.fn("sendAuthRequest")(function* (init: AuthCall) {
  const store = yield* LocalStore;
  const method = init.method ?? "GET";
  if (method === "GET" && init.path === "/get-session") {
    return yield* fetchCachedGetSession(store, init);
  }
  if (method === "POST") {
    const cache = sessionCaches.get(store);
    if (cache !== undefined) cache.cached = null;
  }
  return yield* executeAuthSite(store, init);
});

/** Same-origin JSON call outside the typed contract (Better Auth routes under /api/auth). */
const authFetchImpl = <M, F = M>(
  path: `/${string}`,
  init: AuthRequest,
  onSuccess: (json: Schema.Json) => M,
  onFailure: (failure: Failure) => F,
): Effect.Effect<M | F, never, PageServices> =>
  sendAuthRequest({ ...init, path }).pipe(
    Effect.match({ onSuccess, onFailure: (error) => onFailure(failureFromUnknown(error)) }),
  );

export const authFetch: {
  <M, F = M>(
    init: AuthRequest,
    onSuccess: (json: Schema.Json) => M,
    onFailure: (failure: Failure) => F,
  ): (path: `/${string}`) => Effect.Effect<M | F, never, PageServices>;
  <M, F = M>(
    path: `/${string}`,
    init: AuthRequest,
    onSuccess: (json: Schema.Json) => M,
    onFailure: (failure: Failure) => F,
  ): Effect.Effect<M | F, never, PageServices>;
} = Fn.dual(4, authFetchImpl);
