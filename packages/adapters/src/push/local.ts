/** Non-delivering `PushSender`s: disabled (production default), console (dev) and capture (tests). */
import { type OutboundPush, PushNotAccepted, PushSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type { PushSenderService } from "./shared";

export const DISABLED_PUSH_PROVIDER = "disabled";
export const CONSOLE_PUSH_PROVIDER = "console";
export const CAPTURE_PUSH_PROVIDER = "capture";

/** Push is off: nothing is queued, and a stray send is refused as transient. */
export const disabledPushSender: PushSenderService = PushSender.of({
  enabled: false,
  transports: { fcm: false, webPush: false },
  vapidPublicKey: null,
  send: Effect.fn("DisabledPushSender.send")(() =>
    Effect.fail(PushNotAccepted.make({ cause: { reason: "push disabled" } })),
  ),
});

export const layerDisabledPush: Layer.Layer<PushSender> = Layer.succeed(
  PushSender,
  disabledPushSender,
);

/** Logs the push without its token. */
export const makeConsolePushSender = (vapidPublicKey: string | null = null): PushSenderService =>
  PushSender.of({
    enabled: true,
    transports: { fcm: true, webPush: true },
    vapidPublicKey,
    send: Effect.fn("ConsolePushSender.send")(
      (message: OutboundPush, { idempotencyKey }: { readonly idempotencyKey: string }) =>
        Effect.log(`Push (not sent): ${message.title}`).pipe(
          Effect.annotateLogs({
            platform: message.platform,
            notificationId: message.data.notificationId,
            idempotencyKey,
          }),
          Effect.as({ provider: CONSOLE_PUSH_PROVIDER, providerMessageId: idempotencyKey }),
        ),
    ),
  });

export interface CapturedPush {
  readonly message: OutboundPush;
  readonly idempotencyKey: string;
  readonly providerMessageId: string;
}

export interface CapturePushSender extends PushSenderService {
  /** Captured pushes in send order; a repeated idempotency key is recorded once. */
  readonly captured: Effect.Effect<ReadonlyArray<CapturedPush>>;
  readonly clear: Effect.Effect<void>;
}

/** Records every push and succeeds, deduplicating by idempotency key. */
export const makeCapturePushSender = (
  vapidPublicKey: string | null = null,
): Effect.Effect<CapturePushSender> =>
  Effect.map(Ref.make<ReadonlyArray<CapturedPush>>([]), (store) => ({
    enabled: true,
    transports: { fcm: true, webPush: true },
    vapidPublicKey,
    send: (message, { idempotencyKey }) =>
      Ref.modify(store, (entries) => {
        const previous = Arr.findFirst(entries, (e) => e.idempotencyKey === idempotencyKey);
        if (Option.isSome(previous)) return [previous.value.providerMessageId, entries];
        const providerMessageId = `${CAPTURE_PUSH_PROVIDER}-${entries.length + 1}`;
        return [providerMessageId, [...entries, { message, idempotencyKey, providerMessageId }]];
      }).pipe(
        Effect.map((providerMessageId) => ({ provider: CAPTURE_PUSH_PROVIDER, providerMessageId })),
      ),
    captured: Ref.get(store),
    clear: Ref.set(store, []),
  }));

export const layerCapturePush = (capture: CapturePushSender): Layer.Layer<PushSender> =>
  Layer.succeed(
    PushSender,
    PushSender.of({
      enabled: capture.enabled,
      transports: capture.transports,
      vapidPublicKey: capture.vapidPublicKey,
      send: capture.send,
    }),
  );
