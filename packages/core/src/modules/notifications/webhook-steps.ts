/**
 * Workspace webhook job steps (ADR-0011), run by AlertFanout after its fan-out activity:
 * - `webhookTargets`: ids of the enabled webhooks subscribed to the event's topic; empty while
 *   the WebhookSender is disabled, so nothing is sent;
 * - `deliverWebhook`: one signed POST; records `last_delivered_at` or `last_error`. A refused
 *   address (`WebhookRejected`) is final; a non-2xx or network error fails with `WebhookRetry`
 *   so the workflow retries with backoff (receivers dedupe on the event id).
 * Quiet hours and digests do not apply: webhooks follow the Workspace, not a recipient.
 */
import {
  type AlertEventId,
  AlertTopic,
  WEBHOOK_TEST_TOPIC,
  WEBHOOK_TOPIC_EVENTS,
  WebhookEvent,
  type WebhookId,
  WebhookTestEvent,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  type WebhookNotAccepted,
  WebhookRejected,
  WebhookSecretCipher,
  WebhookSender,
} from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CoreStore } from "../../store/CoreStore";
import type { AlertEventRecord } from "./record";
import { NotificationsRepo } from "./repo";
import { type WebhookRecord, WebhooksRepo } from "./webhooks-repo";

/** Retryable webhook failure (non-2xx or network error); the workflow retries with backoff. */
export class WebhookRetry extends Schema.TaggedError<
  WebhookRetry,
  { readonly brand: unique symbol }
>()("WebhookRetry", { webhookId: Schema.String, error: Schema.String }) {}

export type WebhookDeliveryStatus = "delivered" | "rejected" | "skipped";

/**
 * A stored event the typed `WebhookEvent` cannot encode: a topic or params version from a newer
 * build (ADR-0009). It is sent as stored, never dropped.
 */
const UnknownWebhookEvent = Schema.Struct({
  eventId: Schema.String,
  workspaceId: Schema.String,
  topic: Schema.String,
  severity: Schema.String,
  params: Schema.Unknown,
  resource: Schema.NullOr(Schema.Struct({ type: Schema.String, id: Schema.NullOr(Schema.String) })),
  createdAt: Schema.String,
});

const encodeTest = Schema.encodeEffect(Schema.fromJsonString(WebhookTestEvent));
const encodeEvent = Schema.encodeUnknownEffect(Schema.fromJsonString(WebhookEvent));
const encodeUnknownEvent = Schema.encodeEffect(Schema.fromJsonString(UnknownWebhookEvent));

/** The body `Webhooks.test` sends: a `webhook.test` event without params. */
export const testWebhookBody = (fields: {
  readonly eventId: string;
  readonly workspaceId: string;
  readonly createdAt: string;
}) =>
  // Built from typed fields only, so it always encodes.
  Effect.orDie(encodeTest({ ...fields, topic: WEBHOOK_TEST_TOPIC }));

const ParamsVersion = Schema.Struct({ version: Schema.Union([Schema.Finite, Schema.String]) });
const decodeVersion = Schema.decodeUnknownOption(ParamsVersion);
const isAlertTopic = Schema.is(AlertTopic);

/**
 * Logs an untyped send without `params`. A topic and params version this build knows should
 * always encode, so that is an error; a newer topic or version is expected during rollouts.
 */
const logUntypedSend = Effect.fn("logUntypedSend")(function* (event: AlertEventRecord) {
  const version = decodeVersion(event.params).pipe(
    Option.map((p) => p.version),
    Option.getOrNull,
  );
  const known =
    isAlertTopic(event.topic) &&
    version === WEBHOOK_TOPIC_EVENTS[event.topic].fields.params.fields.version.literal;
  const log = known ? Effect.logError : Effect.logWarning;
  yield* log("webhook body sent without the typed schema").pipe(
    Effect.annotateLogs({ eventId: event.id, topic: event.topic, paramsVersion: String(version) }),
  );
});

/** The signed JSON body, encoded with the public `WebhookEvent` schema. */
export const webhookBody = Effect.fn("webhookBody")(function* (event: AlertEventRecord) {
  const value = {
    eventId: event.id,
    workspaceId: event.workspaceId,
    topic: event.topic,
    severity: event.severity,
    params: event.params ?? null,
    resource:
      event.resourceType === null ? null : { type: event.resourceType, id: event.resourceId },
    createdAt: event.createdAt,
  };
  // Never dropped (ADR-0009); the fallback accepts any stored row, so its failure is a defect.
  return yield* encodeEvent(value).pipe(
    Effect.catchTag("SchemaError", () =>
      Effect.andThen(logUntypedSend(event), Effect.orDie(encodeUnknownEvent(value))),
    ),
  );
});

/** `last_error` text for a failed send; never contains the secret. */
export const describeFailure = (error: WebhookRejected | WebhookNotAccepted): string => {
  if (error._tag === "WebhookRejected") return `rejected: ${error.reason}`;
  return error.status === undefined ? "network_error" : `http_${error.status}`;
};

/**
 * Decrypts the secret and POSTs `body`, signed by the sender. An unreadable secret (wrong or
 * rotated key, corrupt row) is final like a refused address: retrying cannot fix it.
 */
export const sendSigned = Effect.fn("sendSigned")(function* (
  row: WebhookRecord,
  eventId: string,
  body: string,
) {
  const sender = yield* WebhookSender;
  const cipher = yield* WebhookSecretCipher;
  const secret = yield* cipher
    .decrypt(row.secretCiphertext)
    .pipe(
      Effect.catchDefect(() => Effect.fail(WebhookRejected.make({ reason: "secret_unreadable" }))),
    );
  return yield* sender.send({ url: row.url, secret, body, eventId });
});

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const readEvent = Effect.fn("readEvent")(function* (workspaceId: WorkspaceId, id: AlertEventId) {
  const store = yield* CoreStore;
  const repo = yield* NotificationsRepo;
  return yield* store.transaction(repo.lockEvent(workspaceId, id));
});

/** Ids of enabled webhooks subscribed to the event's topic; empty when sending is disabled. */
export const webhookTargets = Effect.fn("webhookTargets")(function* (
  workspaceId: WorkspaceId,
  id: AlertEventId,
) {
  const sender = yield* WebhookSender;
  if (!sender.enabled) return [];
  const event = yield* readEvent(workspaceId, id);
  const repo = yield* WebhooksRepo;
  const rows = yield* repo.enabledForTopic(workspaceId, event.topic);
  return EffectArray.map(rows, (r) => r.id);
});

/** One POST of the event to one webhook; idempotent apart from the receiver's dedupe. */
export const deliverWebhook = Effect.fn("deliverWebhook")(function* (
  workspaceId: WorkspaceId,
  id: AlertEventId,
  webhookId: WebhookId,
) {
  const sender = yield* WebhookSender;
  const repo = yield* WebhooksRepo;
  const row = yield* repo.find(workspaceId, webhookId);
  // Disabled or deleted since the fan-out: nothing to send.
  if (!sender.enabled || Option.isNone(row) || !row.value.enabled) {
    return "skipped" satisfies WebhookDeliveryStatus;
  }
  const event = yield* readEvent(workspaceId, id);
  const body = yield* webhookBody(event);
  const outcome = yield* Effect.result(sendSigned(row.value, event.id, body));
  const at = yield* nowIso;
  if (outcome._tag === "Success") {
    yield* repo.recordResult(workspaceId, webhookId, { _tag: "Delivered", at });
    return "delivered" satisfies WebhookDeliveryStatus;
  }
  const error = describeFailure(outcome.failure);
  yield* repo.recordResult(workspaceId, webhookId, { _tag: "Failed", at, error });
  if (outcome.failure._tag === "WebhookRejected") {
    return "rejected" satisfies WebhookDeliveryStatus;
  }
  return yield* WebhookRetry.make({ webhookId, error });
});
