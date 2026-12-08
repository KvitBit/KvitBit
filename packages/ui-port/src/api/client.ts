/**
 * The typed client over `@kvitbit/api-contract` (ui-port-contracts section 2.3). Presenters reach
 * the server only through `KvitbitApi`; Better Auth routes under `/api/auth` go through the
 * AuthClient port instead.
 */

import { Api } from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import type * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";

import { annotateFailedResponse, isUiError } from "./errors";

const STRONG_ETAG = /^"(0|[1-9]\d{0,9})"$/;

export type KvitbitApiClient = HttpApiClient.ForApi<typeof Api>;

export class KvitbitApi extends Context.Service<KvitbitApi, KvitbitApiClient>()(
  "@kvitbit/ui-port/api/client/KvitbitApi",
) {}

/**
 * How requests authenticate (http-mcp-contracts section 2.1). The web keeps the Better Auth session
 * cookie, so fetch must send credentials; Expo and API Key callers send a bearer value (a session
 * token, or a `kvb_` API Key, which the server binds to its one Workspace).
 */
export type Credentials =
  | { readonly _tag: "SessionCookie" }
  | { readonly _tag: "Bearer"; readonly token: string | Redacted.Redacted<string> };

export const sessionCookie: Credentials = { _tag: "SessionCookie" };
export const bearer = (token: string | Redacted.Redacted<string>): Credentials => ({
  _tag: "Bearer",
  token,
});

export interface KvitbitApiConfig {
  /** Origin the API is served from, e.g. `https://kvitbit.com`. Paths carry `/api/v1`. */
  readonly baseUrl: string | URL;
  readonly credentials: Credentials;
  /**
   * `Accept-Language` for every request (`ctx.locale`). Read per request, so a locale switch
   * applies without rebuilding the layer.
   */
  readonly acceptLanguage: () => string;
  /** Adapter hook (tracing, retries); applied before the auth and language headers. */
  readonly transformClient?: (client: HttpClient.HttpClient) => HttpClient.HttpClient;
}

/** What the last response of a call said, beyond its decoded body (ui-port-contracts 2.3). */
interface ObservedResponse {
  readonly status: number;
  readonly requestId: string | null;
  /** Parsed from a strong `ETag: "<revision>"`. */
  readonly etag: number | null;
  /** `Idempotent-Replayed: true`: the server returned the stored result of this key. */
  readonly replayed: boolean;
}

/**
 * Cell `attempt` provides per command: the response of the latest endpoint call that succeeded
 * (decoded, or returned raw in `response-only` mode), for success metadata. Failures never read
 * it; a decode failure is annotated with its own response (`annotateFailedResponse`), so sibling
 * calls cannot misattribute one.
 */
export interface ResponseCell {
  current: ObservedResponse | null;
}

export class ResponseObserver extends Context.Service<ResponseObserver, ResponseCell>()(
  "@kvitbit/ui-port/api/client/ResponseObserver",
) {}

export const emptyResponseCell = (): ResponseCell => ({ current: null });

/** The response of one endpoint call, provided fresh around each call. */
interface ExchangeCell {
  response: ObservedResponse | null;
}

class Exchange extends Context.Service<Exchange, ExchangeCell>()(
  "@kvitbit/ui-port/api/client/Exchange",
) {}

const parseEtag = (value: string | undefined): number | null => {
  const match = value === undefined ? null : STRONG_ETAG.exec(value);
  return match?.[1] === undefined ? null : Number(match[1]);
};

const observeResponse = (response: HttpClientResponse.HttpClientResponse): ObservedResponse => ({
  status: response.status,
  requestId: response.headers["x-request-id"] ?? null,
  etag: parseEtag(response.headers["etag"]),
  replayed: response.headers["idempotent-replayed"] === "true",
});

const recordResponse = HttpClient.transformResponse(
  Effect.tap((response: HttpClientResponse.HttpClientResponse) =>
    Effect.serviceOption(Exchange).pipe(
      Effect.flatMap((cell) =>
        Effect.sync(() => {
          if (Option.isSome(cell)) cell.value.response = observeResponse(response);
        }),
      ),
    ),
  ),
);

/**
 * Decoding one endpoint call's response, which is in hand: a body that does not decode keeps its
 * error (typed recovery on `SchemaError` still works), annotated with that response's status and
 * request id. Typed wire errors (declared error statuses) and HttpClientErrors carry their response.
 */
const decodingResponse = <A, E, R>(decoded: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.flatMap(Effect.serviceOption(Exchange), (exchange) => {
    const response = Option.isSome(exchange) ? exchange.value.response : null;
    if (response === null) return decoded;
    return decoded.pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (!(isUiError(error) || HttpClientError.isHttpClientError(error))) {
            annotateFailedResponse(error, response);
          }
        }),
      ),
    );
  });

/** Publishes a succeeded call's response to the command's observer, in every response mode. */
const publishResponse = (exchange: ExchangeCell) =>
  Effect.serviceOption(ResponseObserver).pipe(
    Effect.flatMap((cell) =>
      Effect.sync(() => {
        if (Option.isSome(cell) && exchange.response !== null) {
          cell.value.current = exchange.response;
        }
      }),
    ),
  );

/** Gives every endpoint call of a client its own exchange cell (groups are nested records). */
const withExchange = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const exchange: ExchangeCell = { response: null };
    return Effect.tap(Effect.provideService(call, Exchange, exchange), () =>
      publishResponse(exchange),
    );
  });

type MemberOf<T> = T extends object ? T[keyof T] : never;
type ClientMember = MemberOf<KvitbitApiClient>;
type Endpoint = MemberOf<ClientMember>;
type EndpointCall = ReturnType<Endpoint>;

const wrapEndpoint = (endpoint: Endpoint): Endpoint =>
  new Proxy(endpoint, {
    apply(target, receiver, args) {
      // The proxy forwards a call made through the generated client's endpoint signature.
      const call: Effect.Effect<unknown, Effect.Error<EndpointCall>> = Reflect.apply(
        target,
        receiver,
        args,
      );
      return withExchange(call);
    },
  });

const withExchanges = <Client extends Readonly<Record<string, ClientMember | Endpoint>>>(
  client: Client,
): Client => ({
  ...client,
  ...Rec.fromEntries(
    Arr.map(
      Rec.toEntries<string, ClientMember | Endpoint>(client),
      ([name, member]): readonly [string, ClientMember | Endpoint] => [
        name,
        Predicate.isFunction(member) ? wrapEndpoint(member) : withExchanges(member),
      ],
    ),
  ),
});

/** The request pipeline every KvitbitApi call goes through. */
const configureClient =
  (config: KvitbitApiConfig) =>
  (client: HttpClient.HttpClient): HttpClient.HttpClient => {
    const base = (
      config.transformClient === undefined ? client : config.transformClient(client)
    ).pipe(recordResponse);
    const credentials = config.credentials;
    // FetchHttpClient reads RequestInit from the requesting fiber, so set fetch credentials per
    // request, keeping any options the adapter already set. Bearer mode omits cookies so a
    // same-origin session cookie never rides along with an API Key or session token.
    const fetchCredentials = credentials._tag === "Bearer" ? "omit" : "include";
    const withBearer =
      credentials._tag === "Bearer"
        ? base.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(credentials.token)))
        : base;
    const authed = withBearer.pipe(
      HttpClient.transformResponse((effect) =>
        Effect.flatMap(Effect.serviceOption(FetchHttpClient.RequestInit), (init) =>
          Effect.provideService(effect, FetchHttpClient.RequestInit, {
            ...Option.getOrElse(init, () => ({})),
            credentials: fetchCredentials,
          }),
        ),
      ),
    );
    const acceptLanguage = config.acceptLanguage;
    return authed.pipe(
      HttpClient.mapRequest((request) =>
        HttpClientRequest.setHeader(request, "accept-language", acceptLanguage()),
      ),
    );
  };

type ApiGroup = typeof Api extends HttpApi.HttpApi<string, infer Groups> ? Groups : never;

// A task of about this length stays clear of the 50 ms long-task line on a slow phone.
const TASK_BUDGET_MS = 8;

/**
 * An effect that yields to the host once the current task has run for `budgetMs`. Yielding after
 * every step would cost more where `scheduler.postTask` is missing: browsers clamp repeated
 * zero-delay timers to 4 ms.
 */
const taskBudget = (budgetMs: number) =>
  Effect.map(
    Effect.flatMap(Clock.currentTimeMillis, (now) => Ref.make(now)),
    (since) => {
      const restart = Effect.flatMap(Clock.currentTimeMillis, (now) => Ref.set(since, now));
      return Effect.flatMap(Effect.zip(Clock.currentTimeMillis, Ref.get(since)), ([now, start]) =>
        now - start < budgetMs ? Effect.void : Effect.andThen(Effect.yieldNow, restart),
      );
    },
  );

const make = (
  config: KvitbitApiConfig,
): Effect.Effect<KvitbitApiClient, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const httpClient = yield* HttpClient.HttpClient;
    const pause = yield* taskBudget(TASK_BUDGET_MS);
    const options = {
      baseUrl: config.baseUrl,
      httpClient: configureClient(config)(httpClient),
      transformResponse: decodingResponse,
    };
    // Reflecting every endpoint at once is one long main-thread task on a phone, so groups are
    // reflected in tasks of about TASK_BUDGET_MS. The client type requires every contract group.
    const group = <const Id extends HttpApiGroup.Identifier<ApiGroup>>(id: Id) =>
      Effect.tap(HttpApiClient.group(Api, { ...options, group: id }), () => pause);
    const client = yield* Effect.all(
      {
        config: group("config"),
        botProtection: group("botProtection"),
        publicShare: group("publicShare"),
        invitations: group("invitations"),
        cliAuth: group("cliAuth"),
        me: group("me"),
        myWorkspaces: group("myWorkspaces"),
        oauthConsent: group("oauthConsent"),
        registry: group("registry"),
        themes: group("themes"),
        notifications: group("notifications"),
        workspaceNotifications: group("workspaceNotifications"),
        workspace: group("workspace"),
        team: group("team"),
        branding: group("branding"),
        apiKeys: group("apiKeys"),
        connectedApps: group("connectedApps"),
        contacts: group("contacts"),
        priceList: group("priceList"),
        documents: group("documents"),
        shareLinks: group("shareLinks"),
        payments: group("payments"),
        expenses: group("expenses"),
        templates: group("templates"),
        reports: group("reports"),
        taxProfile: group("taxProfile"),
        imports: group("imports"),
        addressBooks: group("addressBooks"),
      },
      { concurrency: 1 },
    );
    // same shape, each endpoint call now running in its own exchange
    return withExchanges(client);
  });

/** KvitbitApi over the adapter's `HttpClient` (tests inject a mock transport here). */
export const layer = (
  config: KvitbitApiConfig,
): Layer.Layer<KvitbitApi, never, HttpClient.HttpClient> => Layer.effect(KvitbitApi)(make(config));

/** KvitbitApi over the platform `fetch` (`FetchHttpClient.Fetch` stays overridable per request). */
export const layerFetch = (config: KvitbitApiConfig): Layer.Layer<KvitbitApi> =>
  layer(config).pipe(Layer.provide(FetchHttpClient.layer));

/**
 * Workspace binding. Every Workspace endpoint takes `workspaceId` as a path parameter (the contract
 * declares no Workspace header); API calls always use the id, never the slug.
 */
interface WorkspaceParams {
  readonly workspaceId: WorkspaceId;
}

function workspaceParams(workspaceId: WorkspaceId): WorkspaceParams;
function workspaceParams<P extends object>(
  workspaceId: WorkspaceId,
  params: P,
): P & WorkspaceParams;
function workspaceParams<P extends object>(
  workspaceId: WorkspaceId,
  params: P | undefined,
): Partial<P> & WorkspaceParams;
function workspaceParams<P extends object>(
  workspaceId: WorkspaceId,
  params?: P,
): Partial<P> & WorkspaceParams {
  const extra: Partial<P> = params ?? {};
  return { ...extra, workspaceId };
}

export const inWorkspace: {
  (params?: undefined): (workspaceId: WorkspaceId) => WorkspaceParams;
  (workspaceId: WorkspaceId, params?: undefined): WorkspaceParams;
  <P extends object>(params: P): (workspaceId: WorkspaceId) => P & WorkspaceParams;
  <P extends object>(workspaceId: WorkspaceId, params: P): P & WorkspaceParams;
  <P extends object>(
    params: P | undefined,
  ): (workspaceId: WorkspaceId) => Partial<P> & WorkspaceParams;
  <P extends object>(workspaceId: WorkspaceId, params: P | undefined): Partial<P> & WorkspaceParams;
} = Fn.dual((args) => Predicate.isString(args[0]), workspaceParams);
