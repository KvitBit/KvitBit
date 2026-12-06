import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { Platform } from "react-native";
import { apiOrigin } from "../config/env";
import { fromMobilePromise, runMobileEffect } from "../runtime/request-intent";
import { readAndroidAppInfo } from "./app-info";
import { readVersionCode } from "./native-release";

export const JS_API_VERSION = 1;

const floorFields = {
  minSupportedVersionCode: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  minSupportedJsApiVersion: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
};
const UpgradeRequiredBody = Schema.TaggedStruct("UpgradeRequired", {
  ...floorFields,
  reason: Schema.Literals(["native", "js"]),
});
const MobileConfigBody = Schema.Struct({
  mobile: Schema.optional(Schema.Struct(floorFields)),
});

export type UpgradeRequired = typeof UpgradeRequiredBody.Type;

let required: UpgradeRequired | undefined;
const listeners = new Set<() => void>();

export const getUpgradeRequired = () => required;

export const subscribeUpgradeRequired = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const reportUpgradeRequired = (value: UpgradeRequired): void => {
  const merged =
    required === undefined
      ? value
      : {
          _tag: value._tag,
          minSupportedVersionCode: Math.max(
            required.minSupportedVersionCode,
            value.minSupportedVersionCode,
          ),
          minSupportedJsApiVersion: Math.max(
            required.minSupportedJsApiVersion,
            value.minSupportedJsApiVersion,
          ),
          reason: required.reason === "native" ? required.reason : value.reason,
        };
  if (
    required?.reason === merged.reason &&
    required.minSupportedVersionCode === merged.minSupportedVersionCode &&
    required.minSupportedJsApiVersion === merged.minSupportedJsApiVersion
  )
    return;
  required = merged;
  for (const listener of listeners) listener();
};

const decodeUpgradeRequired = Schema.decodeUnknownOption(UpgradeRequiredBody);
const decodeMobileConfig = Schema.decodeUnknownOption(MobileConfigBody);
const apiPath = /^\/api\/v\d+(?:\/|$)/;
const positiveVersionCode = /^[1-9]\d*$/;
export const appVersionHeaders = (): Record<string, string> => {
  if (Platform.OS !== "android") return {};
  const versionCode = readAndroidAppInfo().versionCode;
  return versionCode !== null && positiveVersionCode.test(versionCode)
    ? { "X-Kvitbit-App-Version": `${versionCode}/${JS_API_VERSION}` }
    : {};
};

export const observeApiUpgrade = (response: {
  readonly status: number;
  readonly body: unknown;
}) => {
  if (response.status !== 426) return;
  Option.map(decodeUpgradeRequired(response.body), reportUpgradeRequired);
};

const observeUpgrade = (response: Response) =>
  fromMobilePromise(() => response.clone().json()).pipe(
    Effect.tap((body) => Effect.sync(() => observeApiUpgrade({ status: response.status, body }))),
    Effect.ignore,
  );

const withVersion = (init: RequestInit | undefined, input: RequestInfo | URL) => {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  for (const [name, value] of Record.toEntries(appVersionHeaders())) headers.set(name, value);
  return { ...init, headers };
};

const sendMobileApi = Effect.fnUntraced(function* (
  send: typeof globalThis.fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!apiPath.test(url.pathname)) return yield* fromMobilePromise(() => send(input, init));

  const options = Platform.OS === "android" ? withVersion(init, input) : init;
  const response = yield* fromMobilePromise(() => send(input, options));
  if (response.status === 426) yield* observeUpgrade(response);
  return response;
});

// Match FetchHttpClient's request-time default while honoring an injected transport.
const currentFetch = Effect.map(
  Effect.context(),
  (context) => Context.getOrUndefined(context, FetchHttpClient.Fetch) ?? globalThis.fetch,
);

export const mobileApiFetch = Effect.map(currentFetch, (send) =>
  Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) =>
      runMobileEffect(sendMobileApi(send, input, init)),
    send,
  ),
);

const configReason = (floors: (typeof MobileConfigBody.Type)["mobile"], code: string | null) => {
  if (floors === undefined) return;
  const installed = readVersionCode(code);
  if (installed !== undefined && installed < floors.minSupportedVersionCode) return "native";
  if (JS_API_VERSION < floors.minSupportedJsApiVersion) return "js";
};

const loadMobileConfig = Effect.fn("checkMobileConfig")(
  function* (origin: string | undefined) {
    if (Platform.OS !== "android") return;
    const send = yield* currentFetch;
    const signal = yield* Effect.abortSignal;
    const response = yield* sendMobileApi(send, new URL("/api/v1/config", origin ?? apiOrigin()), {
      cache: "no-store",
      signal,
    });
    if (!response.ok) return;
    const body = yield* fromMobilePromise(() => response.json());
    const parsed = decodeMobileConfig(body);
    const floors = Option.getOrUndefined(parsed)?.mobile;
    const reason = configReason(floors, readAndroidAppInfo().versionCode);
    if (floors !== undefined && reason !== undefined) {
      reportUpgradeRequired({ _tag: "UpgradeRequired", ...floors, reason });
    }
  },
  Effect.scoped,
  Effect.timeout("5 seconds"),
  (effect) => Effect.ignore(effect),
);

export const checkMobileConfig = (origin?: string) => loadMobileConfig(origin);
