/**
 * The typed client over `@kvitbit/api-contract` (ui-port-contracts section 2.3). Presenters reach
 * the server only through `KvitbitApi`; Better Auth routes under `/api/auth` go through the
 * AuthClient port instead.
 */

import { Api } from "@kvitbit/api-contract";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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
import type * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";

import { annotateFailedResponse, type FailedResponse, isUiError } from "../errors";

export type KvitbitApiClient = HttpApiClient.ForApi<typeof Api>;

export class KvitbitApi extends Context.Service<KvitbitApi, KvitbitApiClient>()(
  "@kvitbit/ui-port/api/transport/client/KvitbitApi",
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

/** Last response metadata per executing fiber so a decode error keeps its status and request id. */
const lastResponseByFiber = new WeakMap<object, FailedResponse>();

const failedResponseOf = (response: HttpClientResponse.HttpClientResponse): FailedResponse => ({
  status: response.status,
  requestId: response.headers["x-request-id"] ?? null,
});

/**
 * Decoding one endpoint call's response, which is in hand: a body that does not decode keeps its
 * error (typed recovery on `SchemaError` still works), annotated with that response's status and
 * request id. Typed wire errors (declared error statuses) and HttpClientErrors carry their response.
 */
const decodingResponse = <A, E, R>(decoded: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.withFiber((fiber) => {
    const response = lastResponseByFiber.get(fiber);
    lastResponseByFiber.delete(fiber);
    if (response === undefined) return decoded;
    return decoded.pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (!HttpClientError.isHttpClientError(error)) {
            annotateFailedResponse(error, {
              status: response.status,
              requestId: response.requestId,
              undecodable: !isUiError(error),
            });
          }
        }),
      ),
    );
  });

const withRecordResponse = (client: HttpClient.HttpClient): HttpClient.HttpClient =>
  client.pipe(
    HttpClient.transformResponse((effect) =>
      Effect.withFiber((fiber) => {
        lastResponseByFiber.delete(fiber);
        return Effect.tap(effect, (response) =>
          Effect.sync(() => {
            lastResponseByFiber.set(fiber, failedResponseOf(response));
          }),
        );
      }),
    ),
  );

const withFetchCredentials = (
  client: HttpClient.HttpClient,
  fetchCredentials: "include" | "omit" | "same-origin",
): HttpClient.HttpClient =>
  client.pipe(
    HttpClient.transformResponse((effect) =>
      FetchHttpClient.RequestInit.pipe(
        Effect.serviceOption,
        Effect.flatMap((init) =>
          Effect.provideService(effect, FetchHttpClient.RequestInit, {
            ...Option.getOrElse(init, () => ({})),
            credentials: fetchCredentials,
          }),
        ),
      ),
    ),
  );

/** The request pipeline every KvitbitApi call goes through. */
const configureClient =
  (config: KvitbitApiConfig) =>
  (client: HttpClient.HttpClient): HttpClient.HttpClient => {
    const transformed =
      config.transformClient === undefined ? client : config.transformClient(client);
    const base = withRecordResponse(transformed);
    const credentials = config.credentials;
    // FetchHttpClient reads RequestInit from the requesting fiber, so set fetch credentials per
    // request, keeping any options the adapter already set. Bearer mode omits cookies so a
    // same-origin session cookie never rides along with an API Key or session token.
    const fetchCredentials = credentials._tag === "Bearer" ? "omit" : "include";
    const withBearer =
      credentials._tag === "Bearer"
        ? base.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(credentials.token)))
        : base;
    const acceptLanguage = config.acceptLanguage;
    return withFetchCredentials(withBearer, fetchCredentials).pipe(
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
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => Ref.make(now)),
    Effect.map((since) => {
      const restart = Effect.flatMap(Clock.currentTimeMillis, (now) => Ref.set(since, now));
      return Clock.currentTimeMillis.pipe(
        Effect.zip(Ref.get(since)),
        Effect.flatMap(([now, start]) =>
          now - start < budgetMs ? Effect.void : Effect.andThen(Effect.yieldNow, restart),
        ),
      );
    }),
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
    return yield* Effect.all(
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
        workspaceWebhooks: group("workspaceWebhooks"),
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
        bankMovements: group("bankMovements"),
        expenses: group("expenses"),
        templates: group("templates"),
        reports: group("reports"),
        taxProfile: group("taxProfile"),
        imports: group("imports"),
        addressBooks: group("addressBooks"),
        sync: group("sync"),
      },
      { concurrency: 1 },
    );
  });

/** KvitbitApi over the adapter's `HttpClient` (tests inject a mock transport here). */
export const layer = (
  config: KvitbitApiConfig,
): Layer.Layer<KvitbitApi, never, HttpClient.HttpClient> => Layer.effect(KvitbitApi)(make(config));

/** KvitbitApi over the platform `fetch` (`FetchHttpClient.Fetch` stays overridable per request). */
export const layerFetch = (config: KvitbitApiConfig): Layer.Layer<KvitbitApi> =>
  layer(config).pipe(Layer.provide(FetchHttpClient.layer));
