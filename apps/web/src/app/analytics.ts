import { DEVELOPER_DOCS } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { PostHogConfig, Properties } from "posthog-js/dist/module.slim.no-external.js";

const pathOnlyPattern = /[?#]/;
const pathnamePattern = /\/$/;
const resolveApiHostPattern = /\/+$/;

interface AnalyticsConfig {
  readonly posthog?: { readonly apiKey: string; readonly host: string } | null;
}

interface PageviewSdk {
  init(apiKey: string, options: Partial<PostHogConfig>): unknown;
  capture(
    event: "$pageview" | "$web_vitals",
    properties: Properties,
    options?: { send_instantly: true },
  ): unknown;
  observeVitals?(report: (name: string, value: number) => void): void;
}

const MAX_PENDING_PAGEVIEWS = 32;

const pathOnly = (path: string): string => Str.split(pathOnlyPattern)(path)[0];

const ROUTE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/(i|s|share|invite|invitations)\/[^/]+$/, "/$1/[token]"],
  [/^\/auth\/(verify|magic|reset)\/[^/]+$/, "/auth/$1/[token]"],
  [/^\/auth\/[^/]+\/[^/]+$/, "/auth/[kind]/[token]"],
  [/^\/(reset-password|magic-link)\/[^/]+$/, "/$1/[token]"],
  [/^\/consent\/[^/]+$/, "/consent/[id]"],
  [/^\/w\/[^/]+$/, "/w/[id]"],
  [
    /^\/w\/[^/]+\/(documents|templates|expenses|contacts|price-list|reports|settings|more)$/,
    "/w/[id]/$1",
  ],
  [/^\/w\/[^/]+\/documents\/new\/[^/]+$/, "/w/[id]/documents/new/[kind]"],
  [/^\/w\/[^/]+\/documents\/[^/]+\/edit$/, "/w/[id]/documents/[id]/edit"],
  [/^\/w\/[^/]+\/expenses\/capture$/, "/w/[id]/expenses/capture"],
  [/^\/w\/[^/]+\/(documents|templates|expenses|contacts)\/[^/]+$/, "/w/[id]/$1/[id]"],
  [/^\/w\/[^/]+\/reports\/[^/]+$/, "/w/[id]/reports/[report]"],
  [/^\/w\/[^/]+\/settings\/[^/]+$/, "/w/[id]/settings/[section]"],
  [/^\/account\/[^/]+$/, "/account/[tab]"],
  [/^\/error\/[^/]+$/, "/error/[kind]"],
];

const PUBLIC_PATHS = new Set([
  "/",
  "/legal/terms",
  "/legal/privacy",
  "/privacy",
  "/about",
  "/contact",
  "/android",
  "/sign-in",
  "/sign-up",
  "/check-email",
  "/reset-password",
  "/oauth/consent",
  "/cli/authorize",
  "/onboarding",
  ...Arr.map(DEVELOPER_DOCS, (page) => page.path),
]);

const analyticsPathname = (path: string): string => {
  const pathname =
    Str.replace(pathnamePattern, "")(pathOnly(path)) || (Str.startsWith("/")(path) ? "/" : "");
  if (PUBLIC_PATHS.has(pathname)) return pathname;
  for (const [pattern, template] of ROUTE_PATTERNS) {
    if (pattern.test(pathname)) return Str.replace(pattern, template)(pathname);
  }
  return "/[id]";
};

const resolveApiHost = ({
  host,
  origin,
}: {
  readonly host: string;
  readonly origin: string;
}): string =>
  Str.startsWith("/")(host) && !Str.startsWith("//")(host)
    ? Str.replace(resolveApiHostPattern, "")(new URL(host, origin).toString())
    : host;

const stringValue = Schema.is(Schema.String);
const sdkPropertyValue = Schema.is(Schema.Union([Schema.String, Schema.Finite]));

/**
 * Non-PII SDK properties allowed through the deny-by-default sanitizer.
 * Required for cookieless server-hash ingestion ($raw_user_agent) and Web Analytics breakdowns.
 */
const ALLOWED_SDK_PROPERTIES = [
  "$raw_user_agent",
  "$lib",
  "$lib_version",
  "$browser",
  "$browser_version",
  "$os",
  "$os_version",
  "$device_type",
  "$browser_language_prefix",
] as const;

const pageview = (origin: string, pathname: string): Properties => ({
  $current_url: origin + pathname,
  $pathname: pathname,
});

const metricKeys = [
  "$web_vitals_CLS_value",
  "$web_vitals_FCP_value",
  "$web_vitals_INP_value",
  "$web_vitals_LCP_value",
];
const finite = Schema.is(Schema.Finite);

const measurements = (properties: Properties, event: string): Properties => {
  const keys = event === "$web_vitals" ? metricKeys : ["$prev_pageview_duration"];
  const values: Properties = {};
  for (const key of keys) {
    const value = properties[key];
    if (finite(value) && value >= 0) values[key] = value;
  }
  return values;
};

const makeSanitizer = (origin: string, apiKey: string, apiHost: string) => {
  const originHost = URL.parse(origin)?.host;
  // The SDK adds properties such as document title, referrer, and previous path.
  // Keep only the sanitized pageview, cookieless hash fields, and explicitly allowed SDK metadata.
  return (properties: Properties, event: string): Properties => {
    const sanitized: Properties = {
      ...pageview(
        origin,
        analyticsPathname(stringValue(properties["$pathname"]) ? properties["$pathname"] : ""),
      ),
      ...measurements(properties, event),
      token: apiKey,
      distinct_id: "$posthog_cookieless",
      $cookieless_mode: true,
      $process_person_profile: false,
      $geoip_disable: true,
    };
    if (originHost !== undefined) sanitized["$host"] = originHost;
    for (const key of ALLOWED_SDK_PROPERTIES) {
      const value = properties[key];
      if (sdkPropertyValue(value)) sanitized[key] = value;
    }
    if (properties["$lib_custom_api_host"] === apiHost) sanitized["$lib_custom_api_host"] = apiHost;
    return sanitized;
  };
};

const capture = (client: PageviewSdk, ...args: Parameters<PageviewSdk["capture"]>) =>
  Effect.try({
    try: () => client.capture(...args),
    catch: () => "AnalyticsCaptureFailed" as const,
  }).pipe(Effect.ignore);

const initializeSdk = Effect.fn("initializeSdk")(
  function* (
    loadConfig: Effect.Effect<AnalyticsConfig | undefined>,
    loadSdk: Effect.Effect<PageviewSdk, "AnalyticsImportFailed">,
    origin: string,
  ) {
    const config = (yield* loadConfig)?.posthog;
    if (config === undefined || config === null) return null;

    const client = yield* loadSdk;
    const apiHost = resolveApiHost({ host: config.host, origin });
    const sanitize = makeSanitizer(origin, config.apiKey, apiHost);
    yield* Effect.try({
      try: () =>
        client.init(config.apiKey, {
          api_host: apiHost,
          api_transport: "fetch",
          cookieless_mode: "always",
          persistence: "memory",
          autocapture: false,
          capture_pageview: false,
          capture_pageleave: true,
          disable_session_recording: true,
          disable_surveys: true,
          person_profiles: "never",
          advanced_disable_flags: true,
          disable_external_dependency_loading: true,
          capture_performance: false,
          disableDeviceModel: true,
          save_referrer: false,
          save_campaign_params: false,
          sanitize_properties: sanitize,
          before_send: (event) => {
            if (!["$pageview", "$pageleave", "$web_vitals"].includes(event.event)) return null;
            const { uuid, timestamp } = event;
            const sanitizedEvent = {
              event: event.event,
              uuid,
              properties: sanitize(event.properties, event.event),
            };
            return timestamp === undefined ? sanitizedEvent : { ...sanitizedEvent, timestamp };
          },
        }),
      catch: () => "AnalyticsInitializationFailed" as const,
    });
    return client;
  },
  Effect.orElseSucceed(() => null),
);

// Core Web Vitals describe the loaded document, even after SPA navigation.
const observeVitals = ({
  client,
  initialPage,
  runSync,
}: {
  readonly client: PageviewSdk;
  readonly initialPage: Properties;
  readonly runSync: (effect: Effect.Effect<void>) => void;
}) => {
  const report = (name: string, value: number) => {
    const properties = { ...initialPage, [`$web_vitals_${name}_value`]: value };
    runSync(capture(client, "$web_vitals", properties, { send_instantly: true }));
  };
  return Effect.try({
    try: () => client.observeVitals?.(report),
    catch: () => "VitalsUnavailable" as const,
  }).pipe(Effect.ignore);
};

export const createPageviewTracker = ({
  origin,
  runSync,
  loadConfig,
  loadSdk = Effect.tryPromise({
    try: () => import("./analyticsSdk"),
    catch: () => "AnalyticsImportFailed" as const,
  }).pipe(Effect.map((module) => module.analyticsSdk)),
}: {
  readonly origin: string;
  readonly runSync: (effect: Effect.Effect<void>) => void;
  readonly loadConfig: Effect.Effect<AnalyticsConfig | undefined>;
  readonly loadSdk?: Effect.Effect<PageviewSdk, "AnalyticsImportFailed">;
}) => {
  let sdk: PageviewSdk | null | undefined;
  let lastPath: string | undefined;
  const pending: string[] = [];

  const initializeAndFlush = Effect.gen(function* () {
    const client = yield* initializeSdk(loadConfig, loadSdk, origin);
    sdk = client;
    const queued = pending.splice(0);
    if (client !== null && queued[0] !== undefined) {
      yield* Effect.forEach(
        queued,
        (pendingPath) => capture(client, "$pageview", pageview(origin, pendingPath)),
        {
          discard: true,
          concurrency: 1,
        },
      );
      yield* observeVitals({ client, initialPage: pageview(origin, queued[0]), runSync });
    }
  });

  return Effect.fnUntraced(function* (path: string) {
    const pathname = pathOnly(path);
    if (pathname === lastPath || sdk === null) return;
    lastPath = pathname;
    const safePath = analyticsPathname(pathname);
    if (sdk !== undefined) {
      yield* capture(sdk, "$pageview", pageview(origin, safePath));
      return;
    }

    const start = pending.length === 0;
    if (pending.length < MAX_PENDING_PAGEVIEWS) pending.push(safePath);
    if (start) yield* initializeAndFlush.pipe(Effect.forkDetach);
  });
};
