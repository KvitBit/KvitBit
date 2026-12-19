/**
 * Disabled push and webhook ports for server runtime tests (ADR-0010, ADR-0011).
 */
import { PushDevicesRepoMemory } from "@kvitbit/core/testing";
import {
  PushNotAccepted,
  PushSender,
  PushTokenCipher,
  WebhookNotAccepted,
  WebhookSecretCipher,
  WebhookSender,
} from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * Disabled push ports (ADR-0010) for runtime tests: fan-out queues no push rows and the J3
 * re-check skips any existing one as `push_disabled`. Production gets the live ports from
 * `ServerExternalPorts` and the persistence layer.
 */
export const DisabledPushPortsForTests = Layer.mergeAll(
  Layer.succeed(
    PushSender,
    PushSender.of({
      enabled: false,
      transports: { fcm: false, webPush: false },
      vapidPublicKey: null,
      send: Effect.fn("PushSender.send")(() => Effect.fail(PushNotAccepted.make({}))),
    }),
  ),
  Layer.succeed(
    PushTokenCipher,
    PushTokenCipher.of({
      encrypt: Effect.fn("PushTokenCipher.encrypt")(() => Effect.die("push disabled")),
      decrypt: Effect.fn("PushTokenCipher.decrypt")(() => Effect.die("push disabled")),
      hash: Effect.fn("PushTokenCipher.hash")(() => Effect.die("push disabled")),
    }),
  ),
  PushDevicesRepoMemory,
);

/**
 * Disabled webhook ports (ADR-0011) for runtime tests: AlertFanout finds no targets and sends
 * nothing. The `WebhooksRepo` comes from the persistence layer.
 */
export const DisabledWebhookPortsForTests = Layer.mergeAll(
  Layer.succeed(
    WebhookSender,
    WebhookSender.of({
      enabled: false,
      send: Effect.fn("WebhookSender.send")(() => Effect.fail(WebhookNotAccepted.make({}))),
    }),
  ),
  Layer.succeed(
    WebhookSecretCipher,
    WebhookSecretCipher.of({
      encrypt: Effect.fn("WebhookSecretCipher.encrypt")(() => Effect.die("webhooks disabled")),
      decrypt: Effect.fn("WebhookSecretCipher.decrypt")(() => Effect.die("webhooks disabled")),
    }),
  ),
);
