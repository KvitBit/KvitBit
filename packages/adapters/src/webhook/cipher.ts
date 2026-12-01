/**
 * `WebhookSecretCipher` (ADR-0011): the push token cipher's AES-256-GCM `v1:` format under
 * KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY.
 */
import { WebhookSecretCipher } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { DEV_PUSH_TOKEN_KEY, decodePushTokenKey, makePushTokenCipher } from "../push/cipher";

/** Development and test key only; wiring never uses it in production. */
export const DEV_WEBHOOK_SECRET_KEY: string = DEV_PUSH_TOKEN_KEY;

/** A cipher from a base64 32-byte key; an invalid key is a defect (validate it at boot). */
export const makeWebhookSecretCipher = (
  base64Key: string,
): Effect.Effect<WebhookSecretCipher["Service"]> =>
  Option.match(decodePushTokenKey(base64Key), {
    onNone: () => Effect.die(new Error("webhook secret key must be 32 bytes of base64")),
    onSome: (key) =>
      Effect.map(makePushTokenCipher(key), (c) =>
        WebhookSecretCipher.of({ encrypt: c.encrypt, decrypt: c.decrypt }),
      ),
  });

export const layerWebhookSecretCipher = (base64Key: string): Layer.Layer<WebhookSecretCipher> =>
  Layer.effect(WebhookSecretCipher, makeWebhookSecretCipher(base64Key));

const unconfigured = Effect.die(new Error("webhook secret cipher is not configured"));

/** For production without webhooks: any use is a defect. */
export const layerUnconfiguredWebhookSecretCipher: Layer.Layer<WebhookSecretCipher> = Layer.succeed(
  WebhookSecretCipher,
  WebhookSecretCipher.of({
    encrypt: Effect.fn("WebhookSecretCipher.encrypt")(() => unconfigured),
    decrypt: Effect.fn("WebhookSecretCipher.decrypt")(() => unconfigured),
  }),
);
