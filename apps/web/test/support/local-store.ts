/**
 * A pass-through `LocalStore` for page tests: no cache and no outbox. `list`/`get` call the
 * collection's endpoint, `write` sends the intent's endpoint and returns `Confirmed` or
 * `Rejected`, and `online`/`site` reach the mocked `fetch`. Tests that need a `Queued` write or
 * pending rows pass `overrides`.
 */

import {
  BankMovementId,
  ContactId,
  DocumentId,
  ExpenseId,
  NotificationId,
  PriceListItemId,
  TemplateId,
} from "@kvitbit/domain/contract";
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
  type IntentKind,
  type ListRequest,
  type ListValue,
  LocalSession,
  type LocalSessionService,
  LocalStore,
  type LocalStoreService,
  type LookupKind,
  type LookupRequest,
  type LookupValue,
  type RecordRef,
  type RecordValue,
  type SiteRequest,
  type SiteResponse,
  type SyncStatus,
  type WriteInput,
  type WriteValue,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import { RunApi } from "../../src/app/commands";
import { RunShell } from "../../src/app/shell-commands";
import { ViewerPreferences } from "../../src/app/viewer-preferences";

const ORIGIN = "http://localhost";

type AnyListRequest = { readonly [C in CachedCollection]: ListRequest<C> }[CachedCollection];
type AnyGetRequest = { readonly [C in GettableCollection]: GetRequest<C> }[GettableCollection];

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

function listFrom<C extends CachedCollection>(
  client: KvitbitApiClient,
  request: ListRequest<C>,
): Effect.Effect<ListValue<C>, Api.UiError>;
function listFrom(
  client: KvitbitApiClient,
  request: AnyListRequest,
): Effect.Effect<unknown, Api.UiError> {
  const params = { workspaceId: request.workspaceId };
  switch (request.collection) {
    case "contacts":
      return ui(client.contacts.search({ params, headers: {}, query: request.query }));
    case "priceListItems":
      return ui(client.priceList.list({ params, headers: {}, query: request.query }));
    case "expenses":
      return ui(client.expenses.list({ params, headers: {}, query: request.query }));
    case "documents":
      return ui(client.documents.list({ params, headers: {}, query: request.query }));
    case "bankMovements":
      return ui(client.bankMovements.list({ params, headers: {}, query: request.query }));
  }
}

function getFrom<C extends GettableCollection>(
  client: KvitbitApiClient,
  request: GetRequest<C>,
): Effect.Effect<RecordValue<C>, Api.UiError>;
function getFrom(
  client: KvitbitApiClient,
  request: AnyGetRequest,
): Effect.Effect<unknown, Api.UiError> {
  const workspaceId = request.workspaceId;
  switch (request.collection) {
    case "contacts":
      return ui(
        client.contacts.get({ params: { workspaceId, contactId: ContactId.make(request.id) } }),
      );
    case "expenses":
      return ui(
        client.expenses.get({ params: { workspaceId, expenseId: ExpenseId.make(request.id) } }),
      );
    case "documents":
      return ui(
        client.documents.get({ params: { workspaceId, documentId: DocumentId.make(request.id) } }),
      );
    case "bankMovements":
      return ui(
        client.bankMovements.get({
          params: { workspaceId, movementId: BankMovementId.make(request.id) },
        }),
      );
  }
}

/** The double has no outbox, so a queued create's placeholder never reaches the server. */
const serverId = (ref: RecordRef<string>): string =>
  Predicate.isString(ref) ? ref : `pending-${ref.pendingIntentId}`;

/** A Pending ref has no revision yet; the double has no outbox, so any value works there. */
const ifMatch = (revision: number | null) => ({ "if-match": `"${revision ?? 1}"` });

type Writers = {
  readonly [K in IntentKind]: (
    client: KvitbitApiClient,
    requestKey: string,
    input: WriteInput<K>,
  ) => Effect.Effect<WriteValue<K>, Api.UiError>;
};

const writers: Writers = {
  "priceList.create": (client, mintedKey, input) =>
    ui(
      client.priceList.create({
        params: { workspaceId: input.workspaceId },
        headers: Api.idempotencyHeaders(input.requestKey ?? mintedKey),
        payload: input.payload,
      }),
    ),
  "priceList.update": (client, _requestKey, input) =>
    ui(
      client.priceList.update({
        params: {
          workspaceId: input.workspaceId,
          itemId: PriceListItemId.make(serverId(input.itemId)),
        },
        headers: ifMatch(input.expectedRevision),
        payload: input.payload,
      }),
    ),
  "expenses.record": (client, mintedKey, input) =>
    ui(
      client.expenses.record({
        params: { workspaceId: input.workspaceId },
        headers: Api.idempotencyHeaders(input.requestKey ?? mintedKey),
        payload: input.payload,
      }),
    ),
  "expenses.edit": (client, _requestKey, input) =>
    ui(
      client.expenses.edit({
        params: {
          workspaceId: input.workspaceId,
          expenseId: ExpenseId.make(serverId(input.expenseId)),
        },
        headers: ifMatch(input.expectedRevision),
        payload: input.payload,
      }),
    ),
  "templates.create": (client, mintedKey, input) =>
    ui(
      client.templates.create({
        params: { workspaceId: input.workspaceId },
        headers: Api.idempotencyHeaders(input.requestKey ?? mintedKey),
        payload: input.payload,
      }),
    ),
  "templates.update": (client, _key, input) =>
    ui(
      client.templates.update({
        params: { workspaceId: input.workspaceId, templateId: TemplateId.make(input.templateId) },
        headers: ifMatch(input.expectedRevision),
        payload: input.payload,
      }),
    ),
  "templates.removeSchedule": (client, _key, input) =>
    ui(
      client.templates.removeSchedule({
        params: { workspaceId: input.workspaceId, templateId: TemplateId.make(input.templateId) },
        headers: ifMatch(input.expectedRevision),
      }),
    ),
  "notifications.markRead": (client, _key, input) =>
    ui(client.notifications.markRead({ params: { id: NotificationId.make(input.id) } })).pipe(
      Effect.as(null),
    ),
  "notifications.updatePreferences": (client, _key, input) =>
    ui(client.notifications.updatePreferences({ payload: input.payload })),
  "workspaceNotifications.updatePreferences": (client, _key, input) =>
    ui(
      client.workspaceNotifications.updatePreferences({
        params: { workspaceId: input.workspaceId },
        payload: input.payload,
      }),
    ),
  "workspaceWebhooks.updateWebhook": (client, _key, input) =>
    ui(
      client.workspaceWebhooks.updateWebhook({
        params: { workspaceId: input.workspaceId, webhookId: input.webhookId },
        payload: input.payload,
      }),
    ),
  "bankMovements.updateFeed": (client, _key, input) =>
    ui(
      client.bankMovements.updateFeed({
        params: { workspaceId: input.workspaceId, bankAccountId: input.bankAccountId },
        payload: input.payload,
      }),
    ),
  "contacts.create": (client, mintedKey, input) =>
    ui(
      client.contacts.create({
        params: { workspaceId: input.workspaceId },
        headers: Api.idempotencyHeaders(input.requestKey ?? mintedKey),
        payload: input.payload,
      }),
    ),
  "contacts.update": (client, _requestKey, input) =>
    ui(
      client.contacts.update({
        params: {
          workspaceId: input.workspaceId,
          contactId: ContactId.make(serverId(input.contactId)),
        },
        headers: ifMatch(input.expectedRevision),
        payload: input.payload,
      }),
    ),
  "documents.createDraft": (client, mintedKey, input) =>
    ui(
      client.documents.createDraft({
        params: { workspaceId: input.workspaceId },
        headers: Api.idempotencyHeaders(input.requestKey ?? mintedKey),
        payload: input.payload,
      }),
    ),
  "documents.editDraft": (client, _requestKey, input) =>
    ui(
      client.documents.edit({
        params: {
          workspaceId: input.workspaceId,
          documentId: DocumentId.make(serverId(input.documentId)),
        },
        headers: ifMatch(input.expectedRevision),
        payload: input.payload,
      }),
    ),
  "documents.discardDraft": (client, _requestKey, input) =>
    ui(
      client.documents.discardDraft({
        params: {
          workspaceId: input.workspaceId,
          documentId: DocumentId.make(serverId(input.documentId)),
        },
        headers: ifMatch(input.expectedRevision),
      }),
    ).pipe(Effect.as(null)),
  "workspace.updateSettings": (client, _requestKey, input) =>
    ui(
      client.workspace.updateSettings({
        params: { workspaceId: input.workspaceId },
        headers: ifMatch(input.expectedRevision),
        payload: input.payload,
      }),
    ),
  "branding.updateBranding": (client, _requestKey, input) =>
    ui(
      client.branding.updateBranding({
        params: { workspaceId: input.workspaceId },
        headers: ifMatch(input.expectedRevision),
        payload: input.payload,
      }),
    ),
  "account.updatePreferences": (client, _requestKey, input) =>
    ui(
      client.me.updatePreferences({
        headers: ifMatch(input.expectedRevision),
        payload: input.payload,
      }),
    ),
};

const siteBody = (request: SiteRequest) => (base: HttpClientRequest.HttpClientRequest) => {
  const body = request.body;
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

/** `site` over the platform fetch (or a test's `FetchHttpClient.Fetch` override). */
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
let requestKeys = 0;

const read = <A>(value: A) => ({ value, source: "server" as const, pending: [] });

const makeTestLocalStoreImpl = (
  client: KvitbitApiClient,
  overrides: Partial<LocalStoreService>,
): LocalStoreService => ({
  online: (call) => call(client),
  recordForCapture: (request) => ui(client.expenses.record(request)),
  lookup: (request) => lookupFrom(client, request),
  list: (request) => Effect.map(listFrom(client, request), read),
  get: (request) => Effect.map(getFrom(client, request), read),
  snapshot: () => Effect.succeed(EMPTY_SNAPSHOT),
  write: (kind, input) => {
    requestKeys += 1;
    const intentId = `test-intent-${requestKeys}`;
    return writers[kind](client, intentId, input).pipe(
      Effect.match({
        onSuccess: (value) => ({ _tag: "Confirmed" as const, intentId, value }),
        onFailure: (error) => ({ _tag: "Rejected" as const, intent: null, error }),
      }),
    );
  },
  outbox: () => Effect.succeed([]),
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

export const makeTestLocalStore: {
  (overrides: Partial<LocalStoreService>): (client: KvitbitApiClient) => LocalStoreService;
  (client: KvitbitApiClient, overrides: Partial<LocalStoreService>): LocalStoreService;
} = Fn.dual(2, makeTestLocalStoreImpl);

/** `LocalStore` over the typed client and the (mocked) global `fetch`. */
export const testLocalStore = (
  overrides: Partial<LocalStoreService> = {},
): Layer.Layer<LocalStore> =>
  KvitbitApi.pipe(
    Effect.map((client) => makeTestLocalStore(client, overrides)),
    Layer.effect(LocalStore),
    Layer.provide(
      Layer.suspend(() =>
        layerFetch({ baseUrl: ORIGIN, credentials: sessionCookie, acceptLanguage: () => "cs" }),
      ),
    ),
  );

const idleStatus: SyncStatus = {
  mode: "queueing",
  unsynced: 0,
  attention: 0,
  updatePending: false,
  needsSession: false,
};

export const makeTestLocalSession = (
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

export const testLocalSession = (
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
