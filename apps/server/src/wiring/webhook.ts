/**
 * Live `WebhookSender`, `WebhookSecretCipher` and `WebhookSecretGenerator` wiring (ADR-0011)
 * under the typed-mode contract: `KVITBIT_WEBHOOK_MODE` defaults to `disabled` everywhere
 * (production included); `console` and `capture` are forbidden in production. Without
 * `KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY`, non-production runs use the fixed development key
 * and production gets a cipher that refuses to run (validation already requires it for `http`).
 */
import {
  DEV_WEBHOOK_SECRET_KEY,
  disabledWebhookSender,
  generateWebhookSecret,
  layerUnconfiguredWebhookSecretCipher,
  layerWebhookSecretCipher,
  makeCaptureWebhookSender,
  makeConsoleWebhookSender,
  makeHttpWebhookSender,
} from "@kvitbit/adapters/webhook";
import { WebhookSecretGenerator } from "@kvitbit/core";
import { type WebhookSecretCipher, WebhookSender } from "@kvitbit/domain/ports";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  type KvitbitEnv,
  liftValidation,
  loadKvitbitEnv,
  type ResolvedWebhookConfig,
  resolveWebhookConfig,
  WEBHOOK_ENV_VARS,
  webhookConfigFromEnv,
} from "../config-contract";

const senderOf = (mode: ResolvedWebhookConfig["mode"]) => {
  switch (mode) {
    case "disabled":
      return disabledWebhookSender;
    case "console":
      return makeConsoleWebhookSender();
    case "capture":
      return makeCaptureWebhookSender().sender;
    case "http":
      return makeHttpWebhookSender();
  }
};

const cipherLayer = (env: KvitbitEnv, resolved: ResolvedWebhookConfig) => {
  if (resolved.secretKey !== undefined) return layerWebhookSecretCipher(resolved.secretKey);
  return env === "production"
    ? layerUnconfiguredWebhookSecretCipher
    : layerWebhookSecretCipher(DEV_WEBHOOK_SECRET_KEY);
};

/** The webhook ports from already-resolved config (live wiring and tests). */
export const makeWebhookLayers = ({
  env,
  resolved,
}: {
  readonly env: KvitbitEnv;
  readonly resolved: ResolvedWebhookConfig;
}): Layer.Layer<WebhookSender | WebhookSecretCipher | WebhookSecretGenerator> =>
  Layer.mergeAll(
    Layer.sync(WebhookSender, () => senderOf(resolved.mode)),
    cipherLayer(env, resolved),
    Layer.succeed(WebhookSecretGenerator, { generate: generateWebhookSecret }),
  );

const readWebhookEnv = Effect.gen(function* () {
  const entries: Record<string, string | undefined> = {};
  for (const key of WEBHOOK_ENV_VARS) {
    const value = yield* Config.option(Config.String(key));
    entries[key] = Option.getOrUndefined(value);
  }
  return webhookConfigFromEnv(entries);
});

/** Live webhook ports configured from `KVITBIT_ENV` and the `KVITBIT_WEBHOOK_*` variables. */
export const WebhookPortsLive: Layer.Layer<
  WebhookSender | WebhookSecretCipher | WebhookSecretGenerator,
  Config.ConfigError
> = Layer.unwrap(
  Effect.gen(function* () {
    const env = yield* loadKvitbitEnv;
    const raw = yield* readWebhookEnv;
    const resolved = yield* liftValidation(resolveWebhookConfig(env, raw));
    return makeWebhookLayers({ env, resolved });
  }),
);
