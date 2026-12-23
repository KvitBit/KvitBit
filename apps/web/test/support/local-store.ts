/**
 * A pass-through `LocalStore` for page tests: no cache and no outbox. `list`/`get`/`write`/`site`
 * delegate to `@kvitbit/local-adapters/remote` over the mocked `fetch`, so page tests share the
 * real endpoint dispatch without duplicating every collection or intent sender. Tests that need a
 * `Queued` write or pending rows pass `overrides`.
 */

import { LocalRemoteLive, SiteOrigin } from "@kvitbit/local-adapters/remote";
import { Api } from "@kvitbit/ui-port";
import {
  KvitbitApi,
  type KvitbitApiClient,
  layerFetch,
  sessionCookie,
} from "@kvitbit/ui-port/api/transport";
import {
  type CachedCollection,
  EMPTY_SNAPSHOT,
  type GetRequest,
  type GettableCollection,
  INTENT_SPECS,
  type Intent,
  type IntentKind,
  type ListRequest,
  type ListValue,
  LocalRemote,
  type LocalRemoteService,
  LocalSession,
  type LocalSessionService,
  LocalStore,
  type LocalStoreService,
  type LookupKind,
  type LookupRequest,
  type LookupValue,
  type RecordValue,
  type SiteRequest,
  type SiteResponse,
  type SyncStatus,
  type WriteInput,
  type WriteValue,
  type Written,
} from "@kvitbit/ui-port/local";
import { decodeList, decodeRecord, KIND_OPS, type KindOps } from "@kvitbit/ui-port/testing";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { RunApi } from "../../src/app/commands";
import { RunShell } from "../../src/app/shell-commands";
import { ViewerPreferences } from "../../src/app/viewer-preferences";

const ORIGIN = "http://localhost";
const TEST_USER = "test-user";

const ui = Effect.mapError(Api.toUiError);

function lookupFrom<K extends LookupKind>(
  client: KvitbitApiClient,
  request: LookupRequest<K>,
): Effect.Effect<LookupValue<K>, Api.UiError>;
function lookupFrom(
  client: KvitbitApiClient,
  request: LookupRequest,
): Effect.Effect<unknown, Api.UiError> {
  if (request.kind === "preferences") return ui(client.me.getPreferences());
  const params = { workspaceId: request.workspaceId };
  switch (request.kind) {
    case "workspace":
      return ui(client.workspace.current({ params }));
    case "series":
      return ui(client.workspace.listSeries({ params }));
    case "bankAccounts":
      return ui(client.workspace.listBankAccounts({ params }));
    case "templates":
      return ui(client.templates.list({ params }));
    case "branding":
      return ui(client.branding.getBranding({ params }));
    case "taxDefaults":
      return ui(client.taxProfile.defaults({ params }));
    case "taxProfile":
      return ui(client.taxProfile.get({ params }));
  }
}

const read = <A>(value: A) => ({ value, source: "server" as const, pending: [] });

const listFrom = <C extends CachedCollection>(
  remote: LocalRemoteService,
  request: ListRequest<C>,
): Effect.Effect<ListValue<C>, Api.UiError> =>
  remote
    .list(request.workspaceId, request.collection, request.query, null)
    .pipe(
      Effect.flatMap((reply) =>
        reply._tag === "Fresh"
          ? decodeList[request.collection](reply.body).pipe(
              Effect.mapError(() => Api.UiError.unexpected(200)),
            )
          : Effect.fail(Api.UiError.unexpected(304)),
      ),
    );

const getFrom = <C extends GettableCollection>(
  remote: LocalRemoteService,
  request: GetRequest<C>,
): Effect.Effect<RecordValue<C>, Api.UiError> =>
  remote
    .get(request.workspaceId, request.collection, request.id)
    .pipe(
      Effect.flatMap((reply) =>
        reply._tag === "Found"
          ? decodeRecord[request.collection](reply.body).pipe(
              Effect.mapError(() => Api.UiError.unexpected(200)),
            )
          : Effect.fail(reply.error),
      ),
    );

let requestKeys = 0;

type Ops<K extends IntentKind> = KindOps<WriteInput<K>, WriteValue<K>>;

const writeThrough = <K extends IntentKind>(
  remote: LocalRemoteService,
  kind: K,
  input: WriteInput<K>,
): Effect.Effect<Written<K>> =>
  Effect.gen(function* () {
    requestKeys += 1;
    const intentId = `test-intent-${requestKeys}`;
    const ops: Ops<K> = KIND_OPS[kind];
    const payload = yield* ops
      .encode(input)
      .pipe(Effect.mapError(() => Api.UiError.unexpected(422)));
    const target = ops.target(input);
    let targetId: string | null = null;
    if (target !== null) {
      targetId = target._tag === "Server" ? target.id : `pending-${target.intentId}`;
    }
    const intent: Intent = {
      id: intentId,
      kind,
      scope: ops.scopeOf(TEST_USER, input),
      aggregate: ops.aggregate(input) ?? `pending:${intentId}`,
      target,
      requestKey: ops.requestKey(input) ?? intentId,
      expectedRevision: ops.expectedRevision(input) ?? (INTENT_SPECS[kind].isCreate ? null : 1),
      payload,
      createdAt: 0,
      firstSentAt: null,
      attempts: 0,
      seq: requestKeys,
      state: { _tag: "Queued" },
    };
    const sent = yield* remote.send(intent, targetId, Effect.succeed(true));
    if (sent.reply._tag === "Ok") {
      const value = yield* ops
        .decodeValue(sent.reply.body)
        .pipe(Effect.mapError(() => Api.UiError.unexpected(200)));
      return { _tag: "Confirmed" as const, intentId, value } satisfies Written<K>;
    }
    return {
      _tag: "Rejected" as const,
      intent: null,
      error: sent.error ?? Api.UiError.offline,
    } satisfies Written<K>;
  }).pipe(
    Effect.catch((error) => Effect.succeed<Written<K>>({ _tag: "Rejected", intent: null, error })),
  );

const siteBody = (request: SiteRequest) => (base: HttpClientRequest.HttpClientRequest) => {
  const { body } = request;
  if (body === undefined) return Effect.succeed(base);
  if (body._tag === "Json") return HttpClientRequest.bodyJson(base, body.value);
  const form = new FormData();
  for (const part of body.parts) {
    if ("bytes" in part) {
      form.append(
        part.name,
        new Blob([Uint8Array.from(part.bytes)], { type: part.contentType }),
        part.fileName,
      );
    } else {
      form.append(part.name, part.value);
    }
  }
  return base.pipe(HttpClientRequest.bodyFormData(form), Effect.succeed);
};

// Keep test `site` unfiltered so page tests (including `notifications.test.ts` polling `/api/v1/notifications/unread-count`)
// keep their direct fetch pass-through semantics.
const siteFetch = (request: SiteRequest): Effect.Effect<SiteResponse, Api.UiError> =>
  HttpClientRequest.make(request.method)(`${ORIGIN}${request.path}`).pipe(
    HttpClientRequest.setHeaders(request.headers ?? {}),
    siteBody(request),
    Effect.flatMap(HttpClient.execute),
    Effect.flatMap((response) =>
      Effect.map(response.arrayBuffer, (buffer) => ({
        status: response.status,
        headers: response.headers,
        body: new Uint8Array(buffer),
      })),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError(Api.toUiError),
  );

const memory = new Map<string, string>();

const makeTestLocalStoreImpl = (
  client: KvitbitApiClient,
  remote: LocalRemoteService,
  overrides: Partial<LocalStoreService>,
): LocalStoreService => ({
  online: (call) => call(client),
  recordForCapture: (request) => ui(client.expenses.record(request)),
  lookup: (request) => lookupFrom(client, request),
  list: (request) => Effect.map(listFrom(remote, request), read),
  get: (request) => Effect.map(getFrom(remote, request), read),
  snapshot: () => Effect.succeed(EMPTY_SNAPSHOT),
  write: (kind, input) => writeThrough(remote, kind, input),
  outbox: () => Effect.succeed([]),
  awaited: Effect.succeed(new Set<string>()),
  discard: () => Effect.void,
  resolve: () => Effect.void,
  site: siteFetch,
  keyValue: {
    localPresence: (key) => Effect.sync(() => Option.some(memory.has(`local:${key}`))),
    get: (area, key) => Effect.sync(() => Option.fromNullishOr(memory.get(`${area}:${key}`))),
    set: (area, key, value) =>
      Effect.sync(() => {
        memory.set(`${area}:${key}`, value);
      }),
    remove: (area, key) =>
      Effect.sync(() => {
        memory.delete(`${area}:${key}`);
      }),
  },
  changes: Stream.empty,
  deviceUnsynced: Effect.succeed(false),
  ...overrides,
});

/** `LocalStore` over `@kvitbit/local-adapters/remote` and the (mocked) global `fetch`. */
export const testLocalStore = (
  overrides: Partial<LocalStoreService> = {},
): Layer.Layer<LocalStore> =>
  Effect.gen(function* () {
    const client = yield* KvitbitApi;
    const remote = yield* LocalRemote;
    return makeTestLocalStoreImpl(client, remote, overrides);
  }).pipe(
    Layer.effect(LocalStore),
    Layer.provide(
      Layer.provideMerge(
        LocalRemoteLive().pipe(Layer.provide(Layer.succeed(SiteOrigin)(ORIGIN))),
        Layer.suspend(() =>
          layerFetch({
            baseUrl: ORIGIN,
            credentials: sessionCookie,
            acceptLanguage: () => "cs",
          }).pipe(Layer.provideMerge(FetchHttpClient.layer)),
        ),
      ),
    ),
  );

const idleStatus: SyncStatus = {
  mode: "queueing",
  unsynced: 0,
  deferred: 0,
  attention: 0,
  updatePending: false,
  needsSession: false,
};

const makeTestLocalSession = (
  overrides: Partial<LocalSessionService> = {},
): LocalSessionService => ({
  activate: () => Effect.void,
  unsynced: Effect.succeed(0),
  signOut: () => Effect.void,
  onSessionLost: Effect.void,
  status: Stream.make(idleStatus),
  sync: () => Effect.void,
  export: Effect.succeed([]),
  ...overrides,
});

const testLocalSession = (
  overrides: Partial<LocalSessionService> = {},
): Layer.Layer<LocalSession> => Layer.succeed(LocalSession)(makeTestLocalSession(overrides));

/** `RunApi`, `RunShell` and the doubles themselves (for subscriptions): what a test provides. */
export const testRunApi = (
  doubles: {
    readonly store?: Partial<LocalStoreService>;
    readonly session?: Partial<LocalSessionService>;
  } = {},
) => {
  const base = Layer.merge(testLocalStore(doubles.store), testLocalSession(doubles.session));
  const services = ViewerPreferences.layer.pipe(Layer.provideMerge(base));
  return Layer.mergeAll(RunApi.fromClient, RunShell.fromServices).pipe(
    Layer.provideMerge(services),
  );
};
