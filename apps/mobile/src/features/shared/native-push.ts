import type { PushPlatform } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import Constants from "expo-constants";
import { Linking, Platform } from "react-native";

export type PushPermission = "granted" | "denied" | "blocked" | "unsupported";

type NativePushFailure = "unavailable";

export interface NativePush {
  readonly supported: boolean;
  readonly platform: PushPlatform;
  readonly deviceLabel: string;
  readonly requestPermission: Effect.Effect<PushPermission, NativePushFailure>;
  readonly hasPermission: Effect.Effect<boolean, NativePushFailure>;
  readonly getToken: Effect.Effect<string, NativePushFailure>;
  readonly watchToken: (
    receive: (token: string) => void,
  ) => Effect.Effect<() => void, NativePushFailure>;
  readonly openSettings: Effect.Effect<void, NativePushFailure>;
}

const unsupported: NativePush = {
  supported: false,
  platform: "android_fcm",
  deviceLabel: "",
  requestPermission: Effect.succeed("unsupported"),
  hasPermission: Effect.succeed(false),
  getToken: Effect.fail<NativePushFailure>("unavailable"),
  watchToken: () => Effect.succeed(() => undefined),
  openSettings: Effect.void,
};

const fromNative = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: (): NativePushFailure => "unavailable" });

const parseToken = Schema.decodeUnknownOption(
  Schema.Struct({ type: Schema.Literal("android"), data: Schema.NonEmptyString }),
);

const loadNotifications = fromNative(() => import("expo-notifications"));
const hasNativeModule = Effect.map(
  fromNative(() => import("expo")),
  (expo) => expo.requireOptionalNativeModule("ExpoPushTokenManager") !== null,
);

const hasPermission = Effect.gen(function* () {
  if (!(yield* hasNativeModule)) return false;
  const notifications = yield* loadNotifications;
  const result = yield* fromNative(notifications.getPermissionsAsync);
  return result.granted;
});

const requestPermission = Effect.gen(function* () {
  // OTA updates can reach an older binary without the native module.
  if (!(yield* hasNativeModule)) return "unsupported";
  const notifications = yield* loadNotifications;
  // Android requires a channel before the notification permission prompt.
  yield* fromNative(() =>
    notifications.setNotificationChannelAsync("default", {
      name: "Kvitbit",
      importance: notifications.AndroidImportance.DEFAULT,
    }),
  );
  const current = yield* fromNative(notifications.getPermissionsAsync);
  if (current.granted) return "granted";
  if (!current.canAskAgain) return "blocked";
  const permission = yield* fromNative(() => notifications.requestPermissionsAsync());
  if (permission.granted) return "granted";
  return permission.canAskAgain ? "denied" : "blocked";
}).pipe(Effect.map((result): PushPermission => result));

const getToken = Effect.gen(function* () {
  const notifications = yield* loadNotifications;
  const token = yield* fromNative(notifications.getDevicePushTokenAsync);
  const parsed = parseToken(token);
  if (Option.isSome(parsed)) return parsed.value.data;
  return yield* Effect.fail<NativePushFailure>("unavailable");
});

const watchToken = (receive: (token: string) => void) =>
  Effect.flatMap(loadNotifications, (notifications) =>
    Effect.try({
      try: () => {
        const listener = notifications.addPushTokenListener((token) => {
          Option.map(parseToken(token), ({ data }) => receive(data));
        });
        return () => listener.remove();
      },
      catch: (): NativePushFailure => "unavailable",
    }),
  );

const androidPush: NativePush = {
  supported: true,
  platform: "android_fcm",
  deviceLabel: "Android",
  requestPermission,
  hasPermission,
  getToken,
  watchToken,
  openSettings: fromNative(() => Linking.openSettings()),
};

export const nativePush =
  Platform.OS === "android" &&
  Constants.executionEnvironment !== "storeClient" &&
  Constants.expoConfig?.extra?.["androidPushConfigured"] === true
    ? androidPush
    : unsupported;
