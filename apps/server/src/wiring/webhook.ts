/**
 * Live `WebhookSender`, `WebhookSecretCipher` and `WebhookSecretGenerator` wiring (ADR-0011)
 * under the discriminated `@kvitbit/config-contract` webhook driver config.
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
  liftValidation,
  loadKvitbitEnv,
  type ResolvedWebhookCipher,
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

const cipherLayer = (cipher: ResolvedWebhookCipher) => {
  switch (cipher._tag) {
    case "key":
      return layerWebhookSecretCipher(cipher.secretKey);
    case "dev-fallback":
      return layerWebhookSecretCipher(DEV_WEBHOOK_SECRET_KEY);
    case "unconfigured":
      return layerUnconfiguredWebhookSecretCipher;
  }
};

/** The webhook ports from already-resolved config (live wiring and tests). */
export const makeWebhookLayers = ({
  resolved,
}: {
  readonly resolved: ResolvedWebhookConfig;
}): Layer.Layer<WebhookSender | WebhookSecretCipher | WebhookSecretGenerator> =>
  Layer.mergeAll(
    Layer.sync(WebhookSender, () => senderOf(resolved.mode)),
    cipherLayer(resolved.cipher),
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
    return makeWebhookLayers({ resolved });
  }),
);
