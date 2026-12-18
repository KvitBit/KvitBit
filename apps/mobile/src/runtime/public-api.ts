/**
 * Consolidated runtime helpers for public `/api/v1` endpoints (`GET /api/v1/config`,
 * `GET /api/v1/bot-protection/challenges/:scope`). Every request flows through Effect
 * `HttpClient` / `HttpApiClient` with `mobileApiFetch`, attaching `X-Kvitbit-App-Version`
 * and observing HTTP 426 upgrade gates.
 */
import { Api, type BotScope, ConfigView } from "@kvitbit/api-contract";
import { attempt } from "@kvitbit/ui-port/api";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { Platform } from "react-native";
import { apiOrigin } from "../config/env";
import {
  JS_API_VERSION,
  mobileApiFetch,
  parseInstalledVersionCode,
  readInstalledVersionCode,
  reportUpgradeRequired,
} from "./app-version";

const PublicConfig = Schema.Struct({
  mobile: ConfigView.fields.mobile,
  googleSignInEnabled: ConfigView.fields.googleSignInEnabled,
  oauthProviders: ConfigView.fields.oauthProviders,
  analytics: ConfigView.fields.analytics,
});
export type PublicConfig = typeof PublicConfig.Type;

const trailingSlashes = /\/+$/;

const normalizeOrigin = (origin: string): string =>
  EffectString.replace(trailingSlashes, "")(origin);

export const fetchPublicConfig = Effect.fn("MobilePublicApi.fetchConfig")(function* ({
  origin,
  noStore = false,
  timeout = "10 seconds",
}: {
  readonly origin?: string | undefined;
  readonly noStore?: boolean | undefined;
  readonly timeout?: Duration.Input | undefined;
} = {}) {
  const send = yield* mobileApiFetch;
  const request = HttpClient.get(new URL("/api/v1/config", origin ?? apiOrigin())).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(PublicConfig)),
    // @effect-diagnostics-next-line strictEffectProvide:off
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, send),
    Effect.timeout(timeout),
  );
  return yield* noStore
    ? Effect.provideService(request, FetchHttpClient.RequestInit, { cache: "no-store" })
    : request;
});

const configReason = (floors: PublicConfig["mobile"], code: string | null) => {
  if (floors === undefined) return;
  const installed = parseInstalledVersionCode(code);
  if (installed !== undefined && installed < floors.minSupportedVersionCode) return "native";
  if (JS_API_VERSION < floors.minSupportedJsApiVersion) return "js";
};

const loadMobileConfig = Effect.fn("checkMobileConfig")(
  function* (origin: string | undefined) {
    if (Platform.OS !== "android") return;
    const config = yield* fetchPublicConfig({ origin, noStore: true, timeout: "5 seconds" });
    const floors = config.mobile;
    const reason = configReason(floors, readInstalledVersionCode());
    if (floors !== undefined && reason !== undefined) {
      reportUpgradeRequired({ _tag: "UpgradeRequired", ...floors, reason });
    }
  },
  Effect.scoped,
  (effect) => Effect.ignore(effect),
);

export const checkMobileConfig = (origin?: string) => loadMobileConfig(origin);

export type BotChallengeFetch = (input: string, init?: RequestInit) => Promise<Response>;

const wrapFetchImpl = (fetchImpl: BotChallengeFetch): typeof globalThis.fetch =>
  Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) =>
      fetchImpl(input instanceof Request ? input.url : String(input), init),
    globalThis.fetch,
  );

/** Typed `GET /api/v1/bot-protection/challenges/:scope` through `HttpApiClient` and `mobileApiFetch`. */
export const issueBotChallenge = Effect.fn("MobilePublicApi.issueBotChallenge")(function* ({
  origin,
  scope,
  fetchImpl,
}: {
  readonly origin: string;
  readonly scope: BotScope;
  readonly fetchImpl?: BotChallengeFetch | undefined;
}) {
  const send = yield* fetchImpl === undefined
    ? mobileApiFetch
    : mobileApiFetch.pipe(Effect.provideService(FetchHttpClient.Fetch, wrapFetchImpl(fetchImpl)));
  const call = Effect.gen(function* () {
    const baseClient = yield* HttpClient.HttpClient;
    const httpClient = baseClient.pipe(
      HttpClient.mapRequest(HttpClientRequest.setHeader("accept", "application/json")),
    );
    const client = yield* HttpApiClient.group(Api, {
      group: "botProtection",
      baseUrl: normalizeOrigin(origin),
      httpClient,
    });
    return yield* client.issueChallenge({ params: { scope } });
  }).pipe(
    // @effect-diagnostics-next-line strictEffectProvide:off
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, send),
    Effect.provideService(FetchHttpClient.RequestInit, { credentials: "include" }),
  );
  return yield* attempt(call);
});
