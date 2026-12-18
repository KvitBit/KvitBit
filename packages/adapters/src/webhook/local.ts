/** Non-delivering `WebhookSender`s: disabled (default), console (dev) and capture (tests). */
import { type OutboundWebhook, WebhookNotAccepted, WebhookSender } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export type WebhookSenderService = WebhookSender["Service"];

/** Webhooks are off: fan-out sends none, and a stray send is refused as transient. */
export const disabledWebhookSender: WebhookSenderService = WebhookSender.of({
  enabled: false,
  send: Effect.fn("DisabledWebhookSender.send")(() =>
    Effect.fail(WebhookNotAccepted.make({ cause: { reason: "webhooks disabled" } })),
  ),
});

export const layerDisabledWebhooks: Layer.Layer<WebhookSender> = Layer.succeed(
  WebhookSender,
  disabledWebhookSender,
);

/** Logs the POST without its secret or body. */
export const makeConsoleWebhookSender = (): WebhookSenderService =>
  WebhookSender.of({
    enabled: true,
    send: Effect.fn("ConsoleWebhookSender.send")((message: OutboundWebhook) =>
      Effect.log("Webhook (not sent)").pipe(
        Effect.annotateLogs({ url: message.url, eventId: message.eventId }),
        Effect.as({ status: 200, durationMs: 0 }),
      ),
    ),
  });

export interface CaptureWebhookSender {
  readonly sender: WebhookSenderService;
  /** Every POST in send order, secrets included, for assertions. */
  readonly captured: () => ReadonlyArray<OutboundWebhook>;
}

/** Records every POST and answers 200. */
export const makeCaptureWebhookSender = (): CaptureWebhookSender => {
  const store: Array<OutboundWebhook> = [];
  return {
    sender: WebhookSender.of({
      enabled: true,
      send: Effect.fn("CaptureWebhookSender.send")((message: OutboundWebhook) =>
        Effect.sync(() => {
          store.push(message);
          return { status: 200, durationMs: 0 };
        }),
      ),
    }),
    captured: () => [...store],
  };
};
