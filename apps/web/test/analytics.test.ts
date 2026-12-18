import { expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import type { PostHogConfig, Properties } from "posthog-js/dist/module.slim.no-external.js";
import { createPageviewTracker } from "../src/app/analytics";

const origin = "https://kvitbit.test";
const apiKey = "phc_test";
const host = "/_kvb";
const resolvedHost = `${origin}${host}`;
const nextTurn = () => Effect.runPromise(Effect.sleep(1));

const DOC_ID = "0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b";
const CONTACT_ID = "0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6c";
const TEMPLATE_ID = "0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6d";

test("initializes once and restricts analytics to sanitized visits and performance", async () => {
  const init = mock((_key: string, _options: Partial<PostHogConfig>) => undefined);
  const capture = mock((_event: "$pageview", _properties: Properties) => undefined);
  const loadConfig = mock(async () => ({ posthog: { apiKey, host } }));
  const loadSdk = mock(async () => ({ init, capture }));
  const track = createPageviewTracker({
    runSync: Effect.runSync,
    origin,
    loadConfig: Effect.promise(loadConfig),
    loadSdk: Effect.promise(loadSdk),
  });

  await Effect.runPromise(track("/i/v1.short-secret?email=alice@example.test#fragment"));
  await Effect.runPromise(track("/i/v1.short-secret?different=query"));
  await Effect.runPromise(track(`/w/novak-design/documents/${DOC_ID}/edit?tab=items`));
  await nextTurn();
  await Effect.runPromise(track("/reset-password?token=secret"));

  expect(loadConfig).toHaveBeenCalledTimes(1);
  expect(loadSdk).toHaveBeenCalledTimes(1);
  expect(init).toHaveBeenCalledTimes(1);
  expect(init).toHaveBeenCalledWith(
    apiKey,
    expect.objectContaining({
      api_host: resolvedHost,
      persistence: "memory",
      cookieless_mode: "always",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: true,
      disable_session_recording: true,
      disable_surveys: true,
      person_profiles: "never",
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
    }),
  );
  expect(capture.mock.calls).toEqual(
    Arr.map(["/i/:token", "/w/:ws/documents/:id/edit", "/reset-password"], (path) => [
      "$pageview",
      { $current_url: origin + path, $pathname: path },
    ]),
  );

  const options = init.mock.calls[0]?.[1];
  const raw = {
    $current_url: `${origin}/i/v1.private-token?access=secret`,
    $pathname: "/s/v1.private-token?secret#private",
    $host: "other.example.test",
    $lib_custom_api_host: resolvedHost,
    $raw_user_agent: "Mozilla/5.0 KvitbitTest",
    $lib: "web",
    $lib_version: "1.455.4",
    $browser: "Chrome",
    $browser_version: 131,
    $os: "Linux",
    $os_version: "x86_64",
    $device_type: "Desktop",
    $browser_language_prefix: "en",
    $prev_pageview_pathname: "/i/v1.another-private-token",
    $referrer: "https://origin.test/s/v1.private",
    $initial_current_url: "https://origin.test/w/customer/private",
    title: "Invoice 2026-0042",
    email: "alice@example.test",
  };
  const sanitized = {
    $current_url: `${origin}/i/:token`,
    $pathname: "/i/:token",
    $host: "kvitbit.test",
    $lib_custom_api_host: resolvedHost,
    $raw_user_agent: "Mozilla/5.0 KvitbitTest",
    $lib: "web",
    $lib_version: "1.455.4",
    $browser: "Chrome",
    $browser_version: 131,
    $os: "Linux",
    $os_version: "x86_64",
    $device_type: "Desktop",
    $browser_language_prefix: "en",
    token: apiKey,
    distinct_id: "$posthog_cookieless",
    $cookieless_mode: true,
    $process_person_profile: false,
    $geoip_disable: true,
  };
  expect(options?.sanitize_properties?.(raw, "$pageview")).toEqual(sanitized);
  const beforeSend = options?.before_send;
  expect(Predicate.isFunction(beforeSend)).toBe(true);
  if (!Predicate.isFunction(beforeSend)) throw new Error("Expected the asserted result");
  const uuid = "event-id";
  expect(
    beforeSend({ uuid, event: "$pageview", properties: raw, $set: { email: raw.email } }),
  ).toEqual({
    uuid,
    event: "$pageview",
    properties: sanitized,
  });
  const properties = {
    ...raw,
    $prev_pageview_duration: 2.5,
    $web_vitals_LCP_value: 123,
    $web_vitals_CLS_value: 0,
    $web_vitals_INP_value: Number.POSITIVE_INFINITY,
    $web_vitals_FCP_value: "secret",
    $web_vitals_LCP_event: { url: raw.$current_url },
  };
  expect(beforeSend({ uuid, event: "$pageleave", properties })?.properties).toEqual({
    ...sanitized,
    $prev_pageview_duration: 2.5,
  });
  expect(beforeSend({ uuid, event: "$web_vitals", properties })?.properties).toEqual({
    ...sanitized,
    $web_vitals_LCP_value: 123,
    $web_vitals_CLS_value: 0,
  });
  expect(
    beforeSend({
      uuid,
      event: "$pageview",
      properties: { ...raw, $lib_custom_api_host: raw.$current_url },
    })?.properties,
  ).not.toHaveProperty("$lib_custom_api_host");
  expect(beforeSend({ uuid, event: "$autocapture", properties: raw })).toBeNull();
});

test.each([undefined, { posthog: null }, {}])(
  "skips the SDK when analytics config is %p",
  async (config) => {
    const loadSdk = mock(() => Promise.reject(new Error("SDK loaded unexpectedly")));
    const loadConfig = mock(async () => config);
    const track = createPageviewTracker({
      runSync: Effect.runSync,
      origin,
      loadConfig: Effect.promise(loadConfig),
      loadSdk: Effect.promise(loadSdk),
    });

    await Effect.runPromise(track("/sign-in?returnTo=/w/private"));
    await nextTurn();
    await Effect.runPromise(track("/sign-up"));

    expect(loadConfig).toHaveBeenCalledTimes(1);
    expect(loadSdk).not.toHaveBeenCalled();
  },
);

test.each([
  ["/i/v1.short", "/i/:token"],
  ["/s/v1.short", "/i/:token"],
  ["/invite/maria", "/invite/:token"],
  ["/auth/magic/short", "/auth/magic/:token"],
  ["/consent/short", "/oauth/consent"],
  ["/w/customer-slug/contacts/new", "/w/:ws/contacts/new"],
  [`/w/customer-slug/contacts/${CONTACT_ID}`, "/w/:ws/contacts/:id"],
  [`/w/john/templates/${TEMPLATE_ID}`, "/w/:ws/templates/:id"],
  ["/w/john/bank-movements", "/w/:ws/bank-movements"],
  ["/w/john/reports/revenue?period=2026", "/w/:ws/reports/revenue"],
  ["/check-email?email=alice@example.test", "/check-email"],
  ["/w/customer-slug/contacts/123", "/[id]"],
  ["/unknown/alice@example.test", "/[id]"],
  ["/75ed480c81ef90f57173615fa724cfdd2f25ceea", "/[id]"],
])("turns %s into %s before calling PostHog", async (path, expected) => {
  const capture = mock((_event: "$pageview", _properties: Properties) => undefined);
  const track = createPageviewTracker({
    runSync: Effect.runSync,
    origin,
    loadConfig: Effect.succeed({ posthog: { apiKey, host } }),
    loadSdk: Effect.succeed({ init: () => undefined, capture }),
  });

  const separator = Str.includes("?")(path) ? "&" : "?";
  await Effect.runPromise(track(`${path}${separator}term=private#another-secret`));
  await nextTurn();

  expect(capture).toHaveBeenCalledWith("$pageview", {
    $current_url: origin + expected,
    $pathname: expected,
  });
});

test("reports document vitals once against the initial sanitized route", async () => {
  const capture = mock(() => undefined);
  const observeVitals = mock((_report: (name: string, value: number) => void) => undefined);
  const track = createPageviewTracker({
    runSync: Effect.runSync,
    origin,
    loadConfig: Effect.succeed({ posthog: { apiKey, host } }),
    loadSdk: Effect.succeed({ init: () => undefined, capture, observeVitals }),
  });
  await Effect.runPromise(track("/s/v1.private?token=secret"));
  await nextTurn();
  await Effect.runPromise(track("/about"));
  expect(observeVitals).toHaveBeenCalledTimes(1);
  observeVitals.mock.calls[0]?.[0]("INP", 24);
  expect(capture).toHaveBeenLastCalledWith(
    "$web_vitals",
    {
      $current_url: origin + "/i/:token",
      $pathname: "/i/:token",
      $web_vitals_INP_value: 24,
    },
    { send_instantly: true },
  );
});

test("contains SDK failures when a deferred vitals callback fires", async () => {
  const observeVitals = mock((_report: (name: string, value: number) => void) => undefined);
  const capture = mock((event: string) => {
    if (event === "$web_vitals") throw new Error("SDK failed");
  });
  const track = createPageviewTracker({
    runSync: Effect.runSync,
    origin,
    loadConfig: Effect.succeed({ posthog: { apiKey, host } }),
    loadSdk: Effect.succeed({ init: () => undefined, capture, observeVitals }),
  });
  await Effect.runPromise(track("/about"));
  await nextTurn();
  const report = observeVitals.mock.calls[0]?.[0];
  expect(() => report?.("LCP", 100)).not.toThrow();
  expect(capture).toHaveBeenCalledTimes(2);
});
