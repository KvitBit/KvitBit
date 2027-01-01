/**
 * Workspace webhook job steps (ADR-0011, ADR-0016), run by AlertFanout after its fan-out activity:
 * - `webhookTargets`: ids of the enabled webhooks subscribed to the event's topic; empty while
 *   the WebhookSender is disabled, so nothing is sent;
 * - `deliverWebhook`: one signed POST with dynamic dual-signature grace evaluation; records
 *   `last_delivered_at` / `last_error` and inserts a 30-day `workspace_webhook_deliveries` row
 *   on every attempt. A refused address (`WebhookRejected`) is final; a non-2xx or network error
 *   fails with `WebhookRetry` so the workflow retries with backoff.
 */
import {
  type AlertEventId,
  AlertTopic,
  WEBHOOK_TEST_TOPIC,
  WEBHOOK_TOPIC_EVENTS,
  WebhookDeliveryId,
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
  type WebhookSendResult,
} from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import type { AlertEventRecord } from "./record";
import { NotificationsRepo } from "./repo";
import {
  type WebhookDeliveryLogStatus,
  type WebhookDeliveryRecord,
  WebhooksRepo,
} from "./webhooks-repo";

/** Retryable webhook failure (non-2xx or network error); the workflow retries with backoff. */
class WebhookRetry extends Schema.TaggedError<WebhookRetry, { readonly brand: unique symbol }>()(
  "WebhookRetry",
  { webhookId: Schema.String, error: Schema.String },
) {}

type WebhookDeliveryStatus = "delivered" | "rejected" | "skipped";

/** Minimum fields required to sign and POST a webhook (shared by workspace & personal webhooks). */
export interface SigningTarget {
  readonly url: string;
  readonly secretCiphertext: string;
  readonly previousSecretCiphertext: string | null;
  readonly previousSecretExpiresAt: string | null;
}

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
const JsonCodec = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeUnknownOption(JsonCodec);
const encodeJson = Schema.encodeUnknownEffect(JsonCodec);

/** Encodes a stored delivery's JSON payload back to its JSON wire string. */
export const encodePayloadJson = (delivery: Pick<WebhookDeliveryRecord, "payloadJson">) =>
  Effect.orDie(encodeJson(delivery.payloadJson));

/** Parses a JSON wire string for storage in `payload_json`. */
export const decodePayloadJson = (body: string): unknown =>
  Option.getOrElse(decodeJson(body), () => body);

/** The body `Webhooks.test` / `PersonalWebhooks.test` sends: a `webhook.test` event without params. */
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

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const decryptSecret = (cipher: WebhookSecretCipher["Service"], ciphertext: string) =>
  cipher
    .decrypt(ciphertext)
    .pipe(
      Effect.catchDefect((defect) =>
        Effect.logError("Webhook signing secret did not decrypt", defect).pipe(
          Effect.andThen(Effect.fail(WebhookRejected.make({ reason: "secret_unreadable" }))),
        ),
      ),
    );

/** Whether the previous secret is still inside its rotation grace window at `now`. */
export const hasActiveGraceSecret = (input: {
  readonly row: SigningTarget;
  readonly now: string;
}): boolean =>
  input.row.previousSecretCiphertext !== null &&
  input.row.previousSecretExpiresAt !== null &&
  Date.parse(input.row.previousSecretExpiresAt) > Date.parse(input.now);

/**
 * Decrypts the active secret (and previous secret when its grace window is still open at attempt
 * time) and POSTs `body`, signed by the sender. An unreadable secret is final like a refused URL.
 */
export const sendSigned = Effect.fn("sendSigned")(function* (
  row: SigningTarget,
  eventId: string,
  body: string,
) {
  const sender = yield* WebhookSender;
  const cipher = yield* WebhookSecretCipher;
  const secret = yield* decryptSecret(cipher, row.secretCiphertext);
  const now = yield* nowIso;
  const previousSecret =
    hasActiveGraceSecret({ row, now }) && row.previousSecretCiphertext !== null
      ? yield* decryptSecret(cipher, row.previousSecretCiphertext)
      : undefined;
  return yield* sender.send(
    previousSecret === undefined
      ? { url: row.url, secret, body, eventId }
      : { url: row.url, secret, previousSecret, body, eventId },
  );
});

/** Summarizes a `sendSigned` Result into fields for `workspace_webhook_deliveries`. */
export const summarizeSendOutcome = (input: {
  readonly outcome: Result.Result<WebhookSendResult, WebhookRejected | WebhookNotAccepted>;
  readonly at: string;
}): {
  readonly status: WebhookDeliveryLogStatus;
  readonly httpStatus: number | null;
  readonly durationMs: number | null;
  readonly error: string | null;
  readonly deliveredAt: string | null;
} => {
  if (Result.isSuccess(input.outcome)) {
    return {
      status: "delivered",
      httpStatus: input.outcome.success.status,
      durationMs: input.outcome.success.durationMs ?? null,
      error: null,
      deliveredAt: input.at,
    };
  }
  const err = input.outcome.failure;
  return {
    status: err._tag === "WebhookRejected" ? "rejected" : "failed",
    httpStatus: err.status ?? null,
    durationMs: err.durationMs ?? null,
    error: describeFailure(err),
    deliveredAt: null,
  };
};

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

/** One POST of the event to one webhook; logs a 30-day delivery row on every attempt. */
export const deliverWebhook = Effect.fn("deliverWebhook")(function* (
  workspaceId: WorkspaceId,
  id: AlertEventId,
  webhookId: WebhookId,
  attempt = 1,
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
  const summary = summarizeSendOutcome({ outcome, at });
  const deliveryRow: WebhookDeliveryRecord = {
    id: yield* newId(WebhookDeliveryId.make),
    workspaceId,
    webhookId,
    alertEventId: event.id,
    eventId: event.id,
    topic: event.topic,
    status: summary.status,
    httpStatus: summary.httpStatus,
    attempt: Math.max(1, attempt),
    durationMs: summary.durationMs,
    payloadJson: decodePayloadJson(body),
    error: summary.error,
    redeliveredFromId: null,
    deliveredAt: summary.deliveredAt,
    createdAt: at,
  };
  yield* repo.insertDelivery(deliveryRow);
  if (Result.isSuccess(outcome)) {
    yield* repo.recordResult(workspaceId, webhookId, { _tag: "Delivered", at });
    return "delivered" satisfies WebhookDeliveryStatus;
  }
  const error = summary.error ?? describeFailure(outcome.failure);
  yield* repo.recordResult(workspaceId, webhookId, { _tag: "Failed", at, error });
  if (outcome.failure._tag === "WebhookRejected") {
    return "rejected" satisfies WebhookDeliveryStatus;
  }
  return yield* WebhookRetry.make({ webhookId, error });
});
