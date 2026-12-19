/**
 * Push test doubles (ADR-0010): a capturing `PushSender` with a failure queue, a reversible
 * `PushTokenCipher` ("enc:" prefix) and the in-memory `PushDevicesRepo`.
 */
import type { PushDeviceId, PushPlatform, UserId } from "@kvitbit/domain/contract";
import {
  type OutboundPush,
  PushNotAccepted,
  PushSender,
  PushTokenCipher,
  PushTokenInvalid,
  WebhookSecretCipher,
  WebhookSender,
} from "@kvitbit/domain/ports";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Str from "effect/String";
import {
  PushDevicesRepo,
  PushDevicesRepoMemory,
} from "../../../src/modules/notifications/devices-repo";

export interface CapturedPush {
  readonly message: OutboundPush;
  readonly idempotencyKey: string;
}

export class CapturePush extends Context.Service<
  CapturePush,
  {
    readonly sent: Ref.Ref<ReadonlyArray<CapturedPush>>;
    readonly failures: Ref.Ref<ReadonlyArray<"invalid" | "not_accepted">>;
  }
>()("@kvitbit/core/test/modules/notifications/push-fakes/CapturePush") {
  static readonly failNext = (...kinds: ReadonlyArray<"invalid" | "not_accepted">) =>
    Effect.flatMap(CapturePush, (c) => Ref.update(c.failures, (q) => [...q, ...kinds]));
  static readonly sent = Effect.flatMap(CapturePush, (c) => Ref.get(c.sent));
}

const captureLayer = Layer.effect(
  CapturePush,
  Effect.all(
    {
      sent: Ref.make<ReadonlyArray<CapturedPush>>([]),
      failures: Ref.make<ReadonlyArray<"invalid" | "not_accepted">>([]),
    },
    { concurrency: 1 },
  ),
);

const senderLayer = (enabled: boolean) =>
  CapturePush.pipe(
    Effect.map((capture) =>
      PushSender.of({
        enabled,
        transports: { fcm: enabled, webPush: enabled },
        vapidPublicKey: null,
        send: Effect.fn("PushSender.send")(function* (message, opts) {
          const failure = yield* Ref.modify(capture.failures, (q) => [q[0], q.slice(1)]);
          if (failure === "invalid") return yield* PushTokenInvalid.make({});
          if (failure === "not_accepted") return yield* PushNotAccepted.make({});
          yield* Ref.update(capture.sent, (all) => [
            ...all,
            { message, idempotencyKey: opts.idempotencyKey },
          ]);
          return { provider: "capture", providerMessageId: opts.idempotencyKey };
        }),
      }),
    ),
    Layer.effect(PushSender),
  );

const cipherLayer = Layer.succeed(
  PushTokenCipher,
  PushTokenCipher.of({
    encrypt: (token) => Effect.succeed(`enc:${token}`),
    // Anything not written by `encrypt` (e.g. under a rotated key) is a decrypt defect.
    decrypt: (ciphertext) =>
      Str.startsWith("enc:")(ciphertext)
        ? Effect.succeed(Str.slice("enc:".length)(ciphertext))
        : Effect.die("undecryptable push token"),
    hash: (token) => Effect.succeed(`hash:${token}`),
  }),
);

const disabledWebhookLayer = Layer.mergeAll(
  Layer.succeed(
    WebhookSender,
    WebhookSender.of({
      enabled: false,
      send: () => Effect.die("webhook sender is disabled in pushLayer"),
    }),
  ),
  Layer.succeed(
    WebhookSecretCipher,
    WebhookSecretCipher.of({
      encrypt: (secret) => Effect.succeed(`enc:${secret}`),
      decrypt: (ciphertext) =>
        Str.startsWith("enc:")(ciphertext)
          ? Effect.succeed(Str.slice("enc:".length)(ciphertext))
          : Effect.die("undecryptable webhook secret"),
    }),
  ),
);

export const pushLayer = (enabled = true) =>
  Layer.mergeAll(
    senderLayer(enabled),
    cipherLayer,
    PushDevicesRepoMemory,
    disabledWebhookLayer,
  ).pipe(Layer.provideMerge(captureLayer));

/** Provides the push services; push is enabled unless `enabled` is false. */
export const withPush =
  (enabled = true) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provide(effect, pushLayer(enabled));

/** Registers an active device for `userId` with token `token`. */
export const registerDevice = (device: {
  readonly userId: UserId;
  readonly id: PushDeviceId;
  readonly token: string;
  readonly platform?: PushPlatform;
}) =>
  Effect.flatMap(PushDevicesRepo, (repo) =>
    repo.upsert({
      id: device.id,
      userId: device.userId,
      platform: device.platform ?? "android_fcm",
      tokenCiphertext: `enc:${device.token}`,
      tokenHash: `hash:${device.token}`,
      deviceLabel: "Test phone",
      lastSeenAt: "2026-01-01T00:00:00.000Z",
      revokedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    }),
  );

export type PushServices = Layer.Success<ReturnType<typeof pushLayer>>;
