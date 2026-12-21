import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { NativeModules } from "react-native";
import {
  getUpgradeRequired,
  JS_API_VERSION,
  mobileApiFetch,
  reportUpgradeRequired,
  subscribeUpgradeRequired,
  type UpgradeRequired,
} from "../runtime/app-version";
import { checkMobileConfig, fetchPublicConfig } from "../runtime/public-api";

test("mobile transport checks versioned API responses and preserves their body", async () => {
  const requestHeaders: Headers[] = [];
  let response = new Response("{", { status: 426 });
  const send = Object.assign((_input: RequestInfo | URL, init?: RequestInit) => {
    requestHeaders.push(new Headers(init?.headers));
    return Promise.resolve(response);
  }, globalThis.fetch);
  const fetchApi = Effect.runSync(
    mobileApiFetch.pipe(Effect.provideService(FetchHttpClient.Fetch, send)),
  );
  const origin = "https://kvitbit.test";
  const configUrl = new URL("/api/v1/config", origin);
  expect(await (await fetchApi(configUrl)).text()).toBe("{");
  expect(requestHeaders[0]?.has("X-Kvitbit-App-Version")).toBe(false);
  expect(getUpgradeRequired()).toBeUndefined();

  const required = {
    _tag: "UpgradeRequired",
    minSupportedVersionCode: 20,
    minSupportedJsApiVersion: 2,
    reason: "js",
  } satisfies UpgradeRequired;
  const wireBody = {
    ...required,
    code: "UpgradeRequired",
    message: "This app version is no longer supported.",
  };
  response = Response.json(wireBody, { status: 426 });
  await fetchApi(new URL("/api/mobile/releases/latest", origin));
  expect(getUpgradeRequired()).toBeUndefined();
  expect(requestHeaders[1]?.has("X-Kvitbit-App-Version")).toBe(false);

  const observed: (UpgradeRequired | undefined)[] = [];
  const unsubscribe = subscribeUpgradeRequired(() => observed.push(getUpgradeRequired()));
  const appInfoModule = "KvitbitAppInfo";
  const initialAppInfo = NativeModules[appInfoModule];
  NativeModules[appInfoModule] = { versionCode: "15" };
  try {
    const original = await fetchApi(configUrl, { headers: { authorization: "Bearer token" } });
    expect(original).toBe(response);
    expect(await original.json()).toEqual(wireBody);
    expect(requestHeaders[2]?.get("X-Kvitbit-App-Version")).toBe(`15/${JS_API_VERSION}`);
    expect(requestHeaders[2]?.get("authorization")).toBe("Bearer token");
    expect(observed).toEqual([required]);

    response = Response.json({
      mobile: { minSupportedVersionCode: 20, minSupportedJsApiVersion: 2 },
    });
    const check = checkMobileConfig(origin).pipe(
      Effect.provideService(FetchHttpClient.Fetch, send),
    );
    await Effect.runPromise(check);
    expect(observed).toEqual([required, { ...required, reason: "native" }]);
    unsubscribe();
    response = Response.json({
      mobile: { minSupportedVersionCode: 21, minSupportedJsApiVersion: 3 },
    });
    await Effect.runPromise(check);
    expect(getUpgradeRequired()?.minSupportedVersionCode).toBe(21);
    reportUpgradeRequired({
      _tag: "UpgradeRequired",
      minSupportedVersionCode: 20,
      minSupportedJsApiVersion: 4,
      reason: "native",
    });
    expect(getUpgradeRequired()).toEqual({
      _tag: "UpgradeRequired",
      minSupportedVersionCode: 21,
      minSupportedJsApiVersion: 4,
      reason: "native",
    });
    expect(observed).toHaveLength(2);

    response = Response.json({
      googleSignInEnabled: true,
      oauthProviders: ["google", "github"],
      analytics: { posthog: { apiKey: "phc_123", host: "/_kvb" } },
    });
    const publicConfig = await Effect.runPromise(
      fetchPublicConfig({ origin }).pipe(Effect.provideService(FetchHttpClient.Fetch, send)),
    );
    expect(publicConfig).toEqual({
      googleSignInEnabled: true,
      oauthProviders: ["google", "github"],
      analytics: { posthog: { apiKey: "phc_123", host: "/_kvb" } },
    });
  } finally {
    unsubscribe();
    NativeModules[appInfoModule] = initialAppInfo;
  }
});
