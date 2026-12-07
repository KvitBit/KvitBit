import { type OutboundPush, PushNotAccepted, PushSender } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import type { PushSenderService } from "./shared";

type SendOptions = Parameters<PushSenderService["send"]>[1];

/**
 * Routes `web_push` tokens to the Web Push transport and FCM/APNs tokens to FCM. A platform
 * whose transport is not configured is refused as transient, so its devices stay registered.
 */
export const makeRoutingPushSender = (transports: {
  readonly fcm?: PushSenderService;
  readonly webPush?: PushSenderService;
}): PushSenderService => {
  const fcm = transports.fcm?.transports.fcm ?? false;
  const webPush = transports.webPush?.transports.webPush ?? false;
  return PushSender.of({
    enabled: fcm || webPush,
    transports: { fcm, webPush },
    vapidPublicKey: transports.webPush?.vapidPublicKey ?? null,
    send: Effect.fn("RoutingPushSender.send")((message: OutboundPush, opts: SendOptions) => {
      const target = message.platform === "web_push" ? transports.webPush : transports.fcm;
      return target === undefined
        ? Effect.fail(
            PushNotAccepted.make({ cause: { reason: `no transport for ${message.platform}` } }),
          )
        : target.send(message, opts);
    }),
  });
};
