/**
 * Live `PushSender` and `PushTokenCipher` wiring (ADR-0010) under the discriminated
 * `@kvitbit/config-contract` push driver config.
 */
import {
  DEV_PUSH_TOKEN_KEY,
  disabledPushSender,
  layerPushTokenCipher,
  layerUnconfiguredPushTokenCipher,
  makeCapturePushSender,
  makeConsolePushSender,
  makeFcmPushSender,
  makeRoutingPushSender,
  makeWebPushSender,
} from "@kvitbit/adapters/push";
import { PushSender, type PushTokenCipher } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import {
  BootRuntimeConfig,
  type KvitbitEnv,
  type ResolvedFcmCredentials,
  type ResolvedPushConfig,
} from "../config-contract";

const fcmSender = (fcm: ResolvedFcmCredentials) =>
  makeFcmPushSender(
    fcm.serviceAccount !== undefined
      ? { projectId: fcm.projectId, serviceAccount: fcm.serviceAccount }
      : { projectId: fcm.projectId },
  );

const acquirePushSender = Effect.fnUntraced(function* (resolved: ResolvedPushConfig) {
  switch (resolved.mode) {
    case "disabled":
      return disabledPushSender;
    case "console":
      return makeConsolePushSender(resolved.vapid?.publicKey ?? null);
    case "capture":
      return yield* makeCapturePushSender(resolved.vapid?.publicKey ?? null);
    case "fcm": {
      const fcm = yield* fcmSender(resolved.fcm);
      return makeRoutingPushSender({ fcm });
    }
    case "web-push": {
      const webPush = yield* makeWebPushSender(resolved.vapid);
      return makeRoutingPushSender({ webPush });
    }
    case "fcm+web-push": {
      const fcm = yield* fcmSender(resolved.fcm);
      const webPush = yield* makeWebPushSender(resolved.vapid);
      return makeRoutingPushSender({ fcm, webPush });
    }
  }
});

const cipherLayer = (env: KvitbitEnv, resolved: ResolvedPushConfig) => {
  if (resolved.tokenKey !== undefined) {
    return layerPushTokenCipher(resolved.tokenKey);
  }
  return env === "production"
    ? layerUnconfiguredPushTokenCipher
    : layerPushTokenCipher(DEV_PUSH_TOKEN_KEY);
};

/** `PushSender` + `PushTokenCipher` from already-resolved config (live wiring and tests). */
export const makePushLayers = ({
  env,
  resolved,
}: {
  readonly env: KvitbitEnv;
  readonly resolved: ResolvedPushConfig;
}): Layer.Layer<PushSender | PushTokenCipher> =>
  acquirePushSender(resolved).pipe(
    Layer.effect(PushSender),
    // A push service never redirects; following one would bypass the endpoint host allowlist.
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
    Layer.merge(cipherLayer(env, resolved)),
  );

/** Live push ports configured from validated `BootRuntimeConfig`. */
export const PushPortsLive: Layer.Layer<PushSender | PushTokenCipher, never, BootRuntimeConfig> =
  BootRuntimeConfig.pipe(
    Effect.map((boot) => makePushLayers({ env: boot.env, resolved: boot.push })),
    Layer.unwrap,
  );
