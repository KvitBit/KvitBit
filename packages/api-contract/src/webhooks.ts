/**
 * The public outbound webhook contract (ADR-0011). The payload schemas live in
 * `@kvitbit/domain` (core encodes with them); this module adds the signing and delivery
 * constants the webhook adapter uses, the retry policy apps/server's schedule is parity-tested
 * against, and the JSON Schema served at `WEBHOOKS_SCHEMA_PATH`.
 */
import {
  AlertTopic,
  WEBHOOK_TEST_TOPIC,
  WEBHOOK_TOPIC_EVENTS,
  WebhookPayload,
  WebhookTestEvent,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type * as Context from "effect/Context";
import type * as OpenApi from "effect/http-api/OpenApi";
import * as JsonSchema from "effect/JsonSchema";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import type * as Schema from "effect/Schema";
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

/** The signed message: the timestamp header, a dot, then the raw request body. */
export const webhookSignedMessage = (input: {
  readonly timestamp: string;
  readonly body: string;
}): string => `${input.timestamp}.${input.body}`;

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

/** Every body Kvitbit can POST, keyed by topic: the seven Alert topics, then the test event. */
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
