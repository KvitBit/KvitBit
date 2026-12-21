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
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  BootRuntimeConfig,
  type ResolvedWebhookCipher,
  type ResolvedWebhookConfig,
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

/** Live webhook ports configured from validated `BootRuntimeConfig`. */
export const WebhookPortsLive: Layer.Layer<
  WebhookSender | WebhookSecretCipher | WebhookSecretGenerator,
  never,
  BootRuntimeConfig
> = BootRuntimeConfig.pipe(
  Effect.map((boot) => makeWebhookLayers({ resolved: boot.webhook })),
  Layer.unwrap,
);
