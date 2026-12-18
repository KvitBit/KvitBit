/**
 * Live `PushSender` and `PushTokenCipher` wiring (ADR-0010) under the typed-mode contract:
 * `KVITBIT_PUSH_MODE` defaults to `disabled` everywhere (production included); `console` and
 * `capture` are forbidden in production; `fcm`, `web-push` and `fcm+web-push` need
 * `KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY` plus their credentials. Without a key, non-production
 * runs use the fixed development key and production gets a cipher that refuses to run.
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
import * as Redacted from "effect/Redacted";
import { BootRuntimeConfig, type KvitbitEnv, type ResolvedPushConfig } from "../config-contract";

const fcmSender = (fcm: NonNullable<ResolvedPushConfig["fcm"]>) =>
  makeFcmPushSender(
    fcm.serviceAccount !== undefined
      ? { projectId: fcm.projectId, serviceAccount: fcm.serviceAccount }
      : { projectId: fcm.projectId },
  );

const webPushSender = (vapid: NonNullable<ResolvedPushConfig["vapid"]>) =>
  makeWebPushSender({
    publicKey: vapid.publicKey,
    privateKey: Redacted.value(vapid.privateKey),
    subject: vapid.subject,
  });

// resolvePushConfig guarantees the transport's credentials for its mode.
const required = <A>(value: A | undefined, part: string): Effect.Effect<A> =>
  value === undefined
    ? Effect.die(new Error(`push ${part} config missing after validation`))
    : Effect.succeed(value);

const acquirePushSender = Effect.fnUntraced(function* (resolved: ResolvedPushConfig) {
  const vapidPublicKey = resolved.vapid?.publicKey ?? null;
  switch (resolved.mode) {
    case "disabled":
      return disabledPushSender;
    case "console":
      return makeConsolePushSender(vapidPublicKey);
    case "capture":
      return yield* makeCapturePushSender(vapidPublicKey);
    case "fcm": {
      const fcm = yield* Effect.flatMap(required(resolved.fcm, "fcm"), fcmSender);
      return makeRoutingPushSender({ fcm });
    }
    case "web-push": {
      const webPush = yield* Effect.flatMap(required(resolved.vapid, "vapid"), webPushSender);
      return makeRoutingPushSender({ webPush });
    }
    case "fcm+web-push": {
      const fcm = yield* Effect.flatMap(required(resolved.fcm, "fcm"), fcmSender);
      const webPush = yield* Effect.flatMap(required(resolved.vapid, "vapid"), webPushSender);
      return makeRoutingPushSender({ fcm, webPush });
    }
  }
});

const cipherLayer = (env: KvitbitEnv, resolved: ResolvedPushConfig) => {
  if (resolved.tokenKey !== undefined) {
    return resolved.tokenKey.pipe(Redacted.value, layerPushTokenCipher);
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
