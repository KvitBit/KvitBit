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
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import {
  type KvitbitEnv,
  liftValidation,
  loadKvitbitEnv,
  PUSH_ENV_VARS,
  pushConfigFromEnv,
  type ResolvedPushConfig,
  resolvePushConfig,
} from "../config-contract";

const fcmSender = (fcm: NonNullable<ResolvedPushConfig["fcm"]>) =>
  makeFcmPushSender(
    fcm.serviceAccount !== undefined
      ? { projectId: fcm.projectId, serviceAccount: Redacted.make(fcm.serviceAccount) }
      : { projectId: fcm.projectId },
  );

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
      const webPush = yield* Effect.flatMap(required(resolved.vapid, "vapid"), makeWebPushSender);
      return makeRoutingPushSender({ webPush });
    }
    case "fcm+web-push": {
      const fcm = yield* Effect.flatMap(required(resolved.fcm, "fcm"), fcmSender);
      const webPush = yield* Effect.flatMap(required(resolved.vapid, "vapid"), makeWebPushSender);
      return makeRoutingPushSender({ fcm, webPush });
    }
  }
});

const cipherLayer = (env: KvitbitEnv, resolved: ResolvedPushConfig) => {
  if (resolved.tokenKey !== undefined) return layerPushTokenCipher(resolved.tokenKey);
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
  Layer.merge(
    Layer.effect(PushSender, acquirePushSender(resolved)).pipe(
      // A push service never redirects; following one would bypass the endpoint host allowlist.
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
    ),
    cipherLayer(env, resolved),
  );

const readPushEnv = Effect.gen(function* () {
  const entries: Record<string, string | undefined> = {};
  for (const key of PUSH_ENV_VARS) {
    const value = yield* Config.option(Config.String(key));
    entries[key] = Option.getOrUndefined(value);
  }
  return pushConfigFromEnv(entries);
});

/** Live push ports configured from `KVITBIT_ENV` and the `KVITBIT_PUSH_*` variables. */
export const PushPortsLive: Layer.Layer<PushSender | PushTokenCipher, Config.ConfigError> =
  Layer.unwrap(
    Effect.gen(function* () {
      const env = yield* loadKvitbitEnv;
      const raw = yield* readPushEnv;
      const resolved = yield* liftValidation(resolvePushConfig(env, raw));
      return makePushLayers({ env, resolved });
    }),
  );
