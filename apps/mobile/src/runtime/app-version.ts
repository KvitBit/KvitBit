import { UpgradeRequiredDetails } from "@kvitbit/api-contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { NativeModules, Platform } from "react-native";
import { fromMobilePromise, runMobileEffect } from "./request-intent";

export const JS_API_VERSION = 8;

const UpgradeRequiredBody = Schema.TaggedStruct("UpgradeRequired", UpgradeRequiredDetails);
export type UpgradeRequired = typeof UpgradeRequiredBody.Type;

const RawAppVersionModule = Schema.Struct({
  versionCode: Schema.NullOr(Schema.String).pipe(Schema.optional),
});
const decodeAppVersionModule = Schema.decodeUnknownOption(RawAppVersionModule);

const decodeUpgradeRequired = Schema.decodeUnknownOption(UpgradeRequiredBody);
const apiPath = /^\/api\/v\d+(?:\/|$)/;
const positiveVersionCode = /^[1-9]\d*$/;
const numericVersionCode = /^\d+$/;

let required: UpgradeRequired | undefined;
const listeners = new Set<() => void>();

export const readInstalledVersionCode = (): string | null => {
  if (Platform.OS !== "android") return null;
  const parsed = decodeAppVersionModule(NativeModules["KvitbitAppInfo"]);
  return Option.isSome(parsed) ? (parsed.value.versionCode ?? null) : null;
};

export const parseInstalledVersionCode = (code: string | null): number | undefined =>
  code !== null && numericVersionCode.test(code) ? Number(code) : undefined;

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

export const appVersionHeaders = (): Record<string, string> => {
  const versionCode = readInstalledVersionCode();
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
