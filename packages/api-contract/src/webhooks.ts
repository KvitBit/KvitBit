/**
 * The public outbound webhook contract (ADR-0011, ADR-0016). The payload schemas live in
 * `@kvitbit/domain` (core encodes with them); this module adds the signing, rotation and delivery
 * constants the webhook adapter uses, management/delivery/personal webhook schemas, the retry
 * policy apps/server's schedule is parity-tested against, and the JSON Schema served at
 * `WEBHOOKS_SCHEMA_PATH`.
 */
import {
  AlertTopic,
  Page,
  PersonalWebhookId,
  WEBHOOK_TEST_TOPIC,
  WEBHOOK_TOPIC_EVENTS,
  WebhookDeliveryId,
  WebhookId,
  WebhookPayload,
  WebhookTestEvent,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type * as Context from "effect/Context";
import type * as OpenApi from "effect/http-api/OpenApi";
import * as JsonSchema from "effect/JsonSchema";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";

// Signing -------------------------------------------------------------------------------------

/** Request headers of every delivery, lowercase as sent. */
export const WEBHOOK_HEADERS = {
  signature: "x-kvitbit-signature",
  timestamp: "x-kvitbit-timestamp",
  eventId: "x-kvitbit-event-id",
} as const;

export const WEBHOOK_USER_AGENT = "Kvitbit-Webhooks/1";
export const WEBHOOK_CONTENT_TYPE = "application/json";
export const WEBHOOK_SIGNATURE_PREFIX = "sha256=";
export const WEBHOOK_SIGNATURE_ALGORITHM = "HMAC-SHA256";
/** Random bytes in a signing secret; the secret is their base64url text without padding. */
export const WEBHOOK_SECRET_BYTES = 32;
/** Maximum comma-separated signatures accepted in `x-kvitbit-signature` (ADR-0016). */
export const WEBHOOK_SIGNATURE_MAX_CANDIDATES = 8;
/** Default replay window tolerance in seconds (±5 minutes). */
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;
/** Default grace period for dual-signature secret rotation (24 hours, matches retry window). */
export const WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS = 86_400;
/** Maximum grace period for dual-signature secret rotation (7 days). */
export const WEBHOOK_ROTATE_GRACE_MAX_SECONDS = 604_800;

/** The signed message: the timestamp header, a dot, then the raw request body. */
export const webhookSignedMessage = (input: {
  readonly timestamp: string;
  readonly body: string;
}): string => `${input.timestamp}.${input.body}`;

// Management, rotation, delivery log and personal webhook schemas -----------------------------

const WebhookName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120));
const WebhookUrl = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^https:\/\/[^\s]+$/),
);

/** A signed outbound workspace webhook (ADR-0011, ADR-0016). The secret is returned once. */
export const WebhookView = Schema.Struct({
  id: WebhookId,
  name: Schema.String,
  url: Schema.String,
  topics: Schema.Array(AlertTopic),
  enabled: Schema.Boolean,
  previousSecretExpiresAt: Schema.NullOr(Schema.String),
  lastDeliveredAt: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type WebhookView = typeof WebhookView.Type;

export const Webhooks = Schema.Struct({ webhooks: Schema.Array(WebhookView) });
export type Webhooks = typeof Webhooks.Type;

export const WebhookCreate = Schema.Struct({
  name: WebhookName,
  url: WebhookUrl,
  topics: Schema.NonEmptyArray(AlertTopic),
});
export type WebhookCreate = typeof WebhookCreate.Type;

/** Shown once; store it to verify `X-Kvitbit-Signature`. */
export const WebhookCreated = Schema.Struct({ webhook: WebhookView, secret: Schema.String });
export type WebhookCreated = typeof WebhookCreated.Type;

export const WebhookPatch = Schema.Struct({
  name: Schema.optional(WebhookName),
  url: Schema.optional(WebhookUrl),
  topics: AlertTopic.pipe(Schema.NonEmptyArray, Schema.optional),
  enabled: Schema.optional(Schema.Boolean),
});
export type WebhookPatch = typeof WebhookPatch.Type;

export const WebhookTestResult = Schema.Struct({
  delivered: Schema.Boolean,
  status: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
});
export type WebhookTestResult = typeof WebhookTestResult.Type;

/** Input to rotate a webhook signing secret with an optional grace window (0 = immediate). */
export const WebhookRotateInput = Schema.Struct({
  gracePeriodSeconds: Schema.optional(
    Schema.Int.pipe(
      Schema.check(Schema.isBetween({ minimum: 0, maximum: WEBHOOK_ROTATE_GRACE_MAX_SECONDS })),
    ),
  ),
});
export type WebhookRotateInput = typeof WebhookRotateInput.Type;

/** Shown once on rotation; `previousSecretExpiresAt` is `null` when expired immediately. */
export const WebhookRotateResponse = Schema.Struct({
  webhook: WebhookView,
  secret: Schema.String,
  previousSecretExpiresAt: Schema.NullOr(Schema.String),
});
export type WebhookRotateResponse = typeof WebhookRotateResponse.Type;

/** Terminal status recorded for each outbound webhook delivery attempt (ADR-0016 §3.2). */
export const WebhookDeliveryStatus = Schema.Literals(["delivered", "failed", "rejected"]);
export type WebhookDeliveryStatus = typeof WebhookDeliveryStatus.Type;

/** One delivery attempt from the 30-day workspace log or 90-day personal delivery log. */
export const WebhookDeliveryView = Schema.Struct({
  id: WebhookDeliveryId,
  eventId: Schema.String,
  topic: Schema.String,
  status: WebhookDeliveryStatus,
  httpStatus: Schema.NullOr(Schema.Int),
  attempt: Schema.Int,
  durationMs: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  redeliveredFromId: Schema.NullOr(WebhookDeliveryId),
  deliveredAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type WebhookDeliveryView = typeof WebhookDeliveryView.Type;

export const WebhookDeliveriesPage = Page(WebhookDeliveryView);
export type WebhookDeliveriesPage = typeof WebhookDeliveriesPage.Type;

export const WebhookRedeliverResponse = Schema.Struct({
  delivery: WebhookDeliveryView,
});
export type WebhookRedeliverResponse = typeof WebhookRedeliverResponse.Type;

/** An account-wide personal webhook owned by the signed-in member (ADR-0016 §4). */
export const PersonalWebhookView = Schema.Struct({
  id: PersonalWebhookId,
  name: Schema.String,
  url: Schema.String,
  workspaceFilterIds: WorkspaceId.pipe(Schema.Array, Schema.NullOr),
  topics: Schema.Array(AlertTopic),
  enabled: Schema.Boolean,
  previousSecretExpiresAt: Schema.NullOr(Schema.String),
  lastDeliveredAt: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type PersonalWebhookView = typeof PersonalWebhookView.Type;

export const PersonalWebhooks = Schema.Struct({ webhooks: Schema.Array(PersonalWebhookView) });
export type PersonalWebhooks = typeof PersonalWebhooks.Type;

export const PersonalWebhookCreateInput = Schema.Struct({
  name: WebhookName,
  url: WebhookUrl,
  workspaceFilterIds: WorkspaceId.pipe(Schema.Array, Schema.NullOr, Schema.optional),
  topics: Schema.NonEmptyArray(AlertTopic),
});
export type PersonalWebhookCreateInput = typeof PersonalWebhookCreateInput.Type;

export const PersonalWebhookPatchInput = Schema.Struct({
  name: Schema.optional(WebhookName),
  url: Schema.optional(WebhookUrl),
  workspaceFilterIds: WorkspaceId.pipe(Schema.Array, Schema.NullOr, Schema.optional),
  topics: AlertTopic.pipe(Schema.NonEmptyArray, Schema.optional),
  enabled: Schema.optional(Schema.Boolean),
});
export type PersonalWebhookPatchInput = typeof PersonalWebhookPatchInput.Type;

export const PersonalWebhookCreated = Schema.Struct({
  webhook: PersonalWebhookView,
  secret: Schema.String,
});
export type PersonalWebhookCreated = typeof PersonalWebhookCreated.Type;

export const PersonalWebhookRotateResponse = Schema.Struct({
  webhook: PersonalWebhookView,
  secret: Schema.String,
  previousSecretExpiresAt: Schema.NullOr(Schema.String),
});
export type PersonalWebhookRotateResponse = typeof PersonalWebhookRotateResponse.Type;

// Delivery ------------------------------------------------------------------------------------

/** An attempt without a response within this many seconds fails and is retried. */
export const WEBHOOK_TIMEOUT_SECONDS = 10;

/**
 * Retry policy for retryable failures: the delay starts at `initialDelaySeconds`, grows by
 * `factor`, is capped at `maxDelaySeconds`, and retrying stops when the next delay would take
 * the summed delays past `windowSeconds`.
 */
export const WEBHOOK_RETRY = {
  initialDelaySeconds: 30,
  factor: 2,
  maxDelaySeconds: 3600,
  windowSeconds: 86_400,
} as const;

/** The delay in seconds before each retry, in order. */
export const webhookRetryDelays = (): ReadonlyArray<number> =>
  Arr.unfold({ retry: 0, elapsed: 0 }, ({ retry, elapsed }) => {
    const delay = Math.min(
      WEBHOOK_RETRY.initialDelaySeconds * WEBHOOK_RETRY.factor ** retry,
      WEBHOOK_RETRY.maxDelaySeconds,
    );
    return elapsed + delay > WEBHOOK_RETRY.windowSeconds
      ? Option.none()
      : Option.some([delay, { retry: retry + 1, elapsed: elapsed + delay }] as const);
  });

// JSON Schema and OpenAPI ----------------------------------------------------------------------

export const WEBHOOKS_SCHEMA_PATH = "/api/v1/webhooks.schema.json";

/** Every body Kvitbit can POST, keyed by topic: all sixteen Alert topics, then the test event. */
const WEBHOOK_DELIVERIES: ReadonlyArray<{
  readonly topic: string;
  readonly schema: Schema.Top;
}> = [
  ...Arr.map(AlertTopic.literals, (topic) => ({ topic, schema: WEBHOOK_TOPIC_EVENTS[topic] })),
  { topic: WEBHOOK_TEST_TOPIC, schema: WebhookTestEvent },
];

const multiDocument = SchemaRepresentation.toJsonSchemaMultiDocument(
  SchemaRepresentation.toRepresentations([
    WebhookPayload.ast,
    ...Arr.map(WEBHOOK_DELIVERIES, ({ schema }) => schema.ast),
  ]),
);

/** JSON Schema 2020-12 of every webhook body; each event and its params sit in `$defs`. */
export const webhooksJsonSchema: JsonSchema.JsonSchema = {
  $schema: JsonSchema.META_SCHEMA_URI_DRAFT_2020_12,
  $id: WEBHOOKS_SCHEMA_PATH,
  ...multiDocument.schemas[0],
  $defs: multiDocument.definitions,
};

const openApi = JsonSchema.toMultiDocumentOpenApi3_1(multiDocument);

const GUIDE = "See the [webhooks guide](/docs/webhooks).";

const eventText = (topic: string) => ({
  description: `Kvitbit POSTs this body to each enabled webhook subscribed to \`${topic}\`, retrying failed attempts. ${GUIDE}`,
  delivered: "Delivered. A 3xx is rejected; any other status is retried.",
});

// `webhook.test` is not a subscribable topic: the test endpoint sends it once, on request.
const testText = {
  description: `Kvitbit POSTs this body once when you call the webhook test endpoint, whether or not the webhook is enabled, and never retries it. ${GUIDE}`,
  delivered: "Delivered. The test endpoint reports any other status as not delivered.",
};

const webhookOperation = (topic: string, schema: JsonSchema.JsonSchema) => {
  const text = topic === WEBHOOK_TEST_TOPIC ? testText : eventText(topic);
  return {
    post: {
      summary: topic,
      description: text.description,
      requestBody: { required: true, content: { "application/json": { schema } } },
      responses: { "2XX": { description: text.delivered } },
    },
  };
};

/** Adds OpenAPI 3.1 `webhooks` (one per topic) and their schemas to `components.schemas`. */
export const addWebhooksToOpenApi: Context.Service.Shape<typeof OpenApi.Transform> = (spec) => {
  const [, ...bodies] = openApi.schemas;
  const components = spec["components"] ?? {};
  return {
    ...spec,
    webhooks: Rec.fromEntries(
      Arr.zipWith(WEBHOOK_DELIVERIES, bodies, ({ topic }, schema) => [
        topic,
        webhookOperation(topic, schema),
      ]),
    ),
    components: {
      ...components,
      // REST schemas win a name clash, so the parity test sees a changed webhook schema.
      schemas: { ...openApi.definitions, ...components["schemas"] },
    },
  };
};
