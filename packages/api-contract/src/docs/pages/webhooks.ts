import {
  AlertTopic,
  WEBHOOK_TEST_TOPIC,
  WEBHOOK_TOPIC_EVENTS,
  WebhookEvent,
  WebhookTestEvent,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as OpenApi from "effect/http-api/OpenApi";
import type * as JsonSchema from "effect/JsonSchema";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { API_PREFIX } from "../../api";
import { NotificationsGroup, WorkspaceWebhooksGroup } from "../../groups/notifications";
import {
  WEBHOOK_CONTENT_TYPE,
  WEBHOOK_HEADERS,
  WEBHOOK_RETRY,
  WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  WEBHOOK_ROTATE_GRACE_MAX_SECONDS,
  WEBHOOK_SECRET_BYTES,
  WEBHOOK_SIGNATURE_ALGORITHM,
  WEBHOOK_SIGNATURE_MAX_CANDIDATES,
  WEBHOOK_SIGNATURE_PREFIX,
  WEBHOOK_TIMEOUT_SECONDS,
  WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS,
  WEBHOOK_USER_AGENT,
  WEBHOOKS_SCHEMA_PATH,
  webhookRetryDelays,
} from "../../webhooks";
import {
  c,
  code,
  type DocBlock,
  type DocPage,
  list,
  note,
  p,
  section,
  steps,
  table,
} from "../model";

// Field tables, read from each schema's JSON Schema --------------------------------------------

const JsonProperty = Schema.Struct({
  type: Schema.optional(Schema.String),
  enum: Schema.Json.pipe(Schema.Array, Schema.optional),
  anyOf: Schema.Json.pipe(Schema.Array, Schema.optional),
  $ref: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  properties: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
});
type JsonProperty = typeof JsonProperty.Type;

const decodeOption = Schema.decodeUnknownOption(JsonProperty);
const encodeJson = Schema.encodeResult(Schema.fromJsonString(Schema.Json));
type JsonInput = Schema.Json | JsonSchema.JsonSchema | undefined;

const decodeProperty = (json: JsonInput): JsonProperty =>
  Option.getOrElse(decodeOption(json), () => ({}));

const typeOf = (json: JsonInput): string => {
  const property = decodeProperty(json);
  if (property.$ref !== undefined) return "object";
  if (property.anyOf !== undefined) return Arr.join(Arr.map(property.anyOf, typeOf), " or ");
  if (property.enum !== undefined) {
    return Arr.join(
      Arr.map(property.enum, (value) =>
        encodeJson(value).pipe(
          Result.getOrElse(() => ""),
          c,
        ),
      ),
      " or ",
    );
  }
  return property.type ?? "any";
};

/** A documented field: dotted name, type text and the schema's description. */
interface WebhookField {
  readonly name: string;
  readonly type: string;
  readonly description: string;
}

/** Inline objects of a property (itself or an `anyOf` member) get their own rows. */
const nestedObjects = (property: JsonProperty): ReadonlyArray<JsonProperty> =>
  Arr.filter(
    [property, ...Arr.map(property.anyOf ?? [], decodeProperty)],
    (member) => member.properties !== undefined,
  );

const REF_PREFIX = "#/$defs/";

interface Resolved {
  readonly object: JsonProperty;
  readonly definitions: JsonSchema.Definitions;
}

/** `property` itself, or the definition its `$ref` names. */
const deref = (property: JsonProperty, definitions: JsonSchema.Definitions): JsonProperty =>
  property.$ref === undefined
    ? property
    : decodeProperty(definitions[Str.replace(REF_PREFIX, "")(property.$ref)]);

const fieldsOf = (prefix: string, { object, definitions }: Resolved): ReadonlyArray<WebhookField> =>
  Arr.flatMap(Rec.toEntries(object.properties ?? {}), ([key, json]) => {
    const property = decodeProperty(json);
    const name = `${prefix}${key}`;
    const description = property.description ?? deref(property, definitions).description ?? "";
    return [
      { name, type: typeOf(json), description },
      ...Arr.flatMap(nestedObjects(property), (member) =>
        fieldsOf(`${name}.`, { object: member, definitions }),
      ),
    ];
  });

/** The JSON Schema object of `schema`, its `$ref` resolved. */
const objectSchema = (schema: Schema.Top): Resolved => {
  const { schema: root, definitions } = Schema.toJsonSchemaDocument(schema);
  return { object: deref(decodeProperty(root), definitions), definitions };
};

/** The body fields of one topic's event, then its params fields. */
const webhookTopicFields = (topic: AlertTopic) => {
  const event = WEBHOOK_TOPIC_EVENTS[topic];
  return {
    body: fieldsOf("", objectSchema(event)),
    params: fieldsOf("", objectSchema(event.fields.params)),
  };
};

/** Envelope rows shared by every topic; a field whose type varies by topic shows its JSON type. */
const webhookEnvelopeFields = (): ReadonlyArray<WebhookField> => {
  const perTopic = Arr.map(AlertTopic.literals, (topic) => webhookTopicFields(topic).body);
  const [first = []] = perTopic;
  return Arr.map(first, (field) => {
    const same = Arr.every(perTopic, (fields) =>
      Arr.some(fields, (f) => f.name === field.name && f.type === field.type),
    );
    return same ? field : { ...field, type: field.name === "params" ? "object" : "string" };
  });
};

/** Rows of the `webhook.test` body. */
const webhookTestFields = (): ReadonlyArray<WebhookField> =>
  fieldsOf("", objectSchema(WebhookTestEvent));

const fieldTable = (
  fields: ReadonlyArray<WebhookField>,
  describeMissing: (name: string) => string,
) =>
  table(
    ["Field", "Type", "Description"],
    Arr.map(fields, (f) => [
      c(f.name),
      f.type,
      f.description === "" ? describeMissing(f.name) : f.description,
    ]),
  );

/** `topic` and `version` inside `params` come from the domain's versioned params helper. */
const paramsFallback = (name: string) => {
  if (name === "topic") return "Repeats the event topic.";
  if (name === "version") return "Params version.";
  return "";
};

const topicSection = (topic: AlertTopic): DocBlock => {
  const event = WEBHOOK_TOPIC_EVENTS[topic];
  const description = Option.getOrElse(
    Option.fromNullishOr(Schema.resolveAnnotations(event)?.description),
    () => "",
  );
  return section(topic, [
    p(description),
    fieldTable(webhookTopicFields(topic).params, paramsFallback),
  ]);
};

// Retry schedule -------------------------------------------------------------------------------

/** `5430` → `1 h 30 min 30 s`. */
const formatSeconds = (seconds: number): string => {
  const parts = [
    [Math.floor(seconds / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "min"],
    [seconds % 60, "s"],
  ] as const;
  return Arr.join(
    Arr.map(
      Arr.filter(parts, ([amount]) => amount !== 0),
      ([amount, unit]) => `${amount} ${unit}`,
    ),
    " ",
  );
};

interface RetryRow {
  readonly attempt: number;
  readonly delay: number;
  readonly elapsed: number;
}

const retryRows = (): ReadonlyArray<RetryRow> => {
  const delays = webhookRetryDelays();
  const elapsed = Arr.drop(
    Arr.scan(delays, 0, (sum, delay) => sum + delay),
    1,
  );
  return Arr.map(delays, (delay, index) => ({
    attempt: index + 2,
    delay,
    elapsed: elapsed[index] ?? 0,
  }));
};

/** Consecutive retries with the same delay share one row. */
const webhookRetryTable = (): ReadonlyArray<readonly [string, string, string]> =>
  Arr.map(
    Arr.match(retryRows(), {
      onEmpty: () => [],
      onNonEmpty: (rows) => Arr.groupWith(rows, (a, b) => a.delay === b.delay),
    }),
    (group) => {
      const first = Arr.headNonEmpty(group);
      const last = Arr.lastNonEmpty(group);
      return first === last
        ? [String(first.attempt), formatSeconds(first.delay), formatSeconds(first.elapsed)]
        : [
            `${first.attempt} to ${last.attempt}`,
            `${formatSeconds(first.delay)} each`,
            `${formatSeconds(first.elapsed)} to ${formatSeconds(last.elapsed)}`,
          ];
    },
  );

const retrySummary = () => {
  const rows = retryRows();
  const last = Arr.last(rows);
  return {
    attempts: rows.length + 1,
    window: Option.match(last, {
      onNone: () => "0 s",
      onSome: (row) => formatSeconds(row.elapsed),
    }),
  };
};

// Management endpoints -------------------------------------------------------------------------

/** Workspace webhook endpoints, read from `WorkspaceWebhooksGroup`. */
const webhookEndpoints = (): ReadonlyArray<readonly [string, string, string]> =>
  Arr.map(
    Rec.values(WorkspaceWebhooksGroup.endpoints),
    (endpoint) =>
      [
        endpoint.method,
        c(`${API_PREFIX}${endpoint.path}`),
        endpoint.annotations.pipe(
          Context.getOption(OpenApi.Summary),
          Option.getOrElse(() => ""),
        ),
      ] as const,
  );

/** Account-wide personal webhook endpoints (session-only), read from `NotificationsGroup`. */
const personalWebhookEndpoints = (): ReadonlyArray<readonly [string, string, string]> =>
  Arr.map(
    Arr.filter(Rec.values(NotificationsGroup.endpoints), (endpoint) =>
      Str.includes("/notifications/webhooks")(endpoint.path),
    ),
    (endpoint) =>
      [
        endpoint.method,
        c(`${API_PREFIX}${endpoint.path}`),
        endpoint.annotations.pipe(
          Context.getOption(OpenApi.Summary),
          Option.getOrElse(() => ""),
        ),
      ] as const,
  );

// Examples -------------------------------------------------------------------------------------

const encodeExample = Schema.encodeResult(Schema.fromJsonString(WebhookEvent, { space: 2 }));

/** Typed against the schema and encoded with it, so the example cannot drift from it. */
const exampleEvent: WebhookEvent = {
  eventId: "0193a1c2-7d4e-7b51-9f0a-2c6e8d4b1a37",
  workspaceId: "0192f6b0-3c1d-7e2a-8b4f-5a6c7d8e9f01",
  topic: "document.delivery_failed",
  severity: "warning",
  params: {
    topic: "document.delivery_failed",
    version: 1,
    documentId: "0193a1c2-5b3a-7c40-a1d2-e3f4a5b6c7d8",
    deliveryId: "0193a1c2-6c2b-7d31-b2e3-f4a5b6c7d8e9",
    documentNumber: "2026-0042",
    reason: null,
  },
  resource: { type: "Document", id: "0193a1c2-5b3a-7c40-a1d2-e3f4a5b6c7d8" },
  createdAt: "2026-12-08T09:30:00.000Z",
};

/** Node 18+ dual-signature verifier sample; the parity test runs it against the real signer. */
const VERIFY_SAMPLE = `import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SECONDS = ${WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS};
const MAX_SIGNATURES = ${WEBHOOK_SIGNATURE_MAX_CANDIDATES};

// rawBody: the request body exactly as received, as a string. Parse JSON only after this passes.
export function verifyKvitbitWebhook(rawBody, headers, secret) {
  const timestamp = headers["${WEBHOOK_HEADERS.timestamp}"];
  const signatureHeader = headers["${WEBHOOK_HEADERS.signature}"];
  if (typeof timestamp !== "string" || !/^\\d+$/.test(timestamp)) return false;
  if (typeof signatureHeader !== "string" || signatureHeader.length === 0) return false;

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!(age <= TOLERANCE_SECONDS)) return false;

  const candidates = signatureHeader
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (candidates.length === 0 || candidates.length > MAX_SIGNATURES) return false;

  const expected = Buffer.from(
    "${WEBHOOK_SIGNATURE_PREFIX}" + createHmac("sha256", secret).update(\`\${timestamp}.\${rawBody}\`).digest("hex"),
    "utf8",
  );

  let matched = false;
  for (const candidate of candidates) {
    const actual = Buffer.from(candidate, "utf8");
    if (actual.length === expected.length && timingSafeEqual(actual, expected)) {
      matched = true;
    }
  }
  return matched;
}`;

const EXPRESS_SAMPLE = `import express from "express";
import { verifyKvitbitWebhook } from "./verify-kvitbit-webhook.js";

const app = express();
const seen = new Set(); // use a database table in production

app.post("/kvitbit/webhooks", express.raw({ type: "${WEBHOOK_CONTENT_TYPE}" }), (req, res) => {
  const rawBody = req.body.toString("utf8");
  if (!verifyKvitbitWebhook(rawBody, req.headers, process.env.KVITBIT_WEBHOOK_SECRET)) {
    return res.sendStatus(401);
  }
  const event = JSON.parse(rawBody);
  if (!seen.has(event.eventId)) {
    seen.add(event.eventId);
    // Hand the event to a queue here and answer quickly.
  }
  res.sendStatus(204);
});`;

// Page -----------------------------------------------------------------------------------------

const headerRows = [
  ["`content-type`", c(WEBHOOK_CONTENT_TYPE)],
  ["`user-agent`", c(WEBHOOK_USER_AGENT)],
  [c(WEBHOOK_HEADERS.eventId), `The event id, equal to ${c("eventId")} in the body.`],
  [
    c(WEBHOOK_HEADERS.timestamp),
    "Unix time in seconds when this attempt was signed. Every retry gets a new timestamp and signature.",
  ],
  [
    c(WEBHOOK_HEADERS.signature),
    `${c(`${WEBHOOK_SIGNATURE_PREFIX}<hex>`)} (or ${c(`${WEBHOOK_SIGNATURE_PREFIX}<current>, ${WEBHOOK_SIGNATURE_PREFIX}<previous>`)} during a secret rotation grace window): lowercase hex ${WEBHOOK_SIGNATURE_ALGORITHM} of the signed message.`,
  ],
];

const retry = retrySummary();

export const webhooksDoc: DocPage = {
  id: "webhooks",
  path: "/docs/webhooks",
  mirror: "/docs/webhooks.md",
  navTitle: "Webhooks",
  title: "Kvitbit webhooks",
  description:
    "Receive signed workspace events over HTTPS: payload schemas, signature verification, delivery status handling, and retries.",
  blocks: [
    p(
      `A webhook sends workspace events to your HTTPS endpoint as signed JSON ${c("POST")} requests. Delivery is at least once: the same event can arrive more than once, so deduplicate on its id. The [JSON Schema](${WEBHOOKS_SCHEMA_PATH}) describes every body, and the [OpenAPI document](${API_PREFIX}/openapi.json) lists them under ${c("webhooks")}.`,
    ),
    section("Set up a webhook", [
      steps([
        "Sign in as a workspace owner or admin.",
        `Open Workspace Settings → Notifications (${c("/w/<workspace-slug>/settings/notifications")}) and add a webhook with a name, an ${c("https://")} URL and the topics to send.`,
        `Copy the signing secret. Kvitbit shows it once; it is ${WEBHOOK_SECRET_BYTES} random bytes as base64url text.`,
        "Send a test event and check that your endpoint answers with a 2xx status.",
      ]),
      p(
        `The same operations are available over REST, the CLI (${c("kvitbit webhooks ...")}), and Remote MCP. Workspace webhooks require an owner or admin role and the ${c("webhooks:read")} (list and delivery log) or ${c("webhooks:write")} (create, update, delete, test, rotate, expire, redeliver) scope when called with an API key or MCP OAuth token.`,
      ),
      table(["Method", "Path", "Operation"], webhookEndpoints()),
      p(
        `Creating a webhook takes ${c("name")}, ${c("url")} and a non-empty ${c("topics")} list, and returns the webhook with its ${c("secret")}. Each webhook reports ${c("previousSecretExpiresAt")}, ${c("lastDeliveredAt")} and ${c("lastError")}. The test endpoint sends a signed ${c(WEBHOOK_TEST_TOPIC)} event once, without retries, and returns ${c('{"delivered": ..., "status": ..., "error": ...}')}; ${c('"error": "disabled"')} means the server sends no webhooks.`,
      ),
      note(
        `Self-hosted servers send webhooks only with ${c("KVITBIT_WEBHOOK_MODE=http")}; the default, ${c("disabled")}, sends nothing. Signing secrets are stored encrypted under ${c("KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY")} (32 bytes, base64), which production requires in ${c("http")} mode.`,
      ),
    ]),
    section("Rotate signing secrets", [
      p(
        `Call ${c("POST .../rotate-secret")} to generate a fresh signing secret without downtime. By default the previous secret stays active for a grace window of ${formatSeconds(WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS)} (${WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS} seconds, up to ${formatSeconds(WEBHOOK_ROTATE_GRACE_MAX_SECONDS)} / ${WEBHOOK_ROTATE_GRACE_MAX_SECONDS} seconds). Pass ${c('{"gracePeriodSeconds": 0}')} to cut over immediately—for example on suspected compromise or when your receiver checks only a single signature.`,
      ),
      p(
        `While ${c("previousSecretExpiresAt")} is in the future, Kvitbit signs every delivery, retry, test, and manual redeliver with both secrets in a comma-separated list: ${c(`${WEBHOOK_SIGNATURE_PREFIX}<current>, ${WEBHOOK_SIGNATURE_PREFIX}<previous>`)}. Every retry re-checks expiry at send time. Once your receiver runs with the new secret, call ${c("POST .../expire-previous-secret")} to clear the previous secret immediately.`,
      ),
      note(
        `Before using a non-zero grace window, make sure your endpoint splits ${c(WEBHOOK_HEADERS.signature)} on ${c(",")} and accepts any matching ${c(WEBHOOK_SIGNATURE_PREFIX)} signature. If your verifier compares the whole header as one string, rotate with ${c("gracePeriodSeconds: 0")}.`,
      ),
    ]),
    section("Delivery log and redeliver", [
      p(
        `Kvitbit retains Workspace webhook delivery attempts for 30 days (including status ${c("delivered")}, ${c("failed")}, or ${c("rejected")}, HTTP status, attempt number, duration in milliseconds, and error). Call ${c("GET .../deliveries")} to inspect recent attempts and ${c("POST .../deliveries/:deliveryId/redeliver")} to resend a recorded payload immediately with fresh signing headers and current SSRF and secret checks; each redeliver writes a new delivery log entry referencing ${c("redeliveredFromId")}.`,
      ),
    ]),
    section("Personal webhooks", [
      p(
        `Any signed-in member can configure account-wide personal webhooks under ${c("/api/v1/notifications/webhooks")} (session-only). Personal webhooks deliver your own Member Alerts across all your workspaces or an explicit ${c("workspaceFilterIds")} subset, respect your personal ${c("webhook")} channel preferences, per-workspace overrides, and quiet hours deferral, and retain 90 days of delivery history.`,
      ),
      table(["Method", "Path", "Operation"], personalWebhookEndpoints()),
    ]),
    section("Payload", [
      p(
        `Every event body has the same envelope. ${c("topic")} decides the shape of ${c("params")}. Ignore fields you do not know: new ones can appear without a version change. Expect topics and ${c("params.version")} values you do not know as well, for example while Kvitbit rolls out a new release, and answer them with a 2xx.`,
      ),
      fieldTable(webhookEnvelopeFields(), () => ""),
      code(
        "json",
        Result.getOrElse(encodeExample(exampleEvent), () => ""),
      ),
    ]),
    section("Topics", [
      p(
        `Each topic below lists its ${c("params")} fields. ${c("params.version")} is ${c("1")} for every topic today.`,
      ),
      ...Arr.map(AlertTopic.literals, topicSection),
    ]),
    section("Test event", [
      p(
        `The test endpoint sends a ${c(WEBHOOK_TEST_TOPIC)} body. It is signed like any event but has no ${c("severity")}, ${c("params")} or ${c("resource")}.`,
      ),
      fieldTable(webhookTestFields(), () => ""),
    ]),
    section("Headers", [table(["Header", "Value"], headerRows)]),
    section("Verify signatures", [
      steps([
        "Read the raw request body before any JSON parsing. Re-serialized JSON does not match the signature.",
        `Validate ${c(WEBHOOK_HEADERS.timestamp)} is a strict integer Unix timestamp within ±${WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS} seconds of your clock.`,
        `Build the signed message: the ${c(WEBHOOK_HEADERS.timestamp)} value, a dot, then the raw body: ${c("<timestamp>.<body>")}.`,
        `Compute ${WEBHOOK_SIGNATURE_ALGORITHM} of that message. The key is the secret string's UTF-8 bytes, used as shown; do not base64-decode it.`,
        `Split ${c(WEBHOOK_HEADERS.signature)} on ${c(",")}, trim each token (accepting at most ${WEBHOOK_SIGNATURE_MAX_CANDIDATES} signatures), and compare ${c(WEBHOOK_SIGNATURE_PREFIX)} plus the lowercase hex digest against every candidate in constant time without short-circuiting.`,
        "Deduplicate accepted deliveries on `x-kvitbit-event-id` for at least 24 hours.",
      ]),
      code("js", VERIFY_SAMPLE),
      p("With Express, keep the raw body for that route:"),
      code("js", EXPRESS_SAMPLE),
    ]),
    section("Delivery and responses", [
      p(
        `Kvitbit sends one request per enabled webhook subscribed to the event's topic. Webhooks deliver independently and in no guaranteed order; quiet hours and digests do not apply.`,
      ),
      table(
        ["Outcome", "Result"],
        [
          ["Any 2xx status", "Delivered. `lastDeliveredAt` is updated and `lastError` cleared."],
          [
            "Any 3xx status",
            "Rejected, not retried: redirects are not followed. `lastError` is `rejected: redirects are not followed`.",
          ],
          ["Any other status (4xx, 5xx)", "Retried. `lastError` is `http_<status>`."],
          [
            `A connection idle for ${WEBHOOK_TIMEOUT_SECONDS} seconds before the response, or a network error`,
            "Retried. `lastError` is `network_error`.",
          ],
          [
            "A URL Kvitbit will not call: not `https`, with credentials, a `localhost`, `.localhost` or `.internal` host, or an address that is not public (for example loopback, private, link-local, CGNAT, multicast, reserved or documentation ranges), including after DNS resolution",
            "Rejected, not retried. `lastError` starts with `rejected:`.",
          ],
        ],
      ),
      list([
        `Start answering within ${WEBHOOK_TIMEOUT_SECONDS} seconds. Queue slow work and reply first.`,
        "Answer 2xx for duplicates and for topics you ignore, or Kvitbit retries them.",
      ]),
    ]),
    section("Retries", [
      p(
        `Retries wait ${formatSeconds(WEBHOOK_RETRY.initialDelaySeconds)} first, double the wait each time up to ${formatSeconds(WEBHOOK_RETRY.maxDelaySeconds)}, and stop before the waits would pass ${formatSeconds(WEBHOOK_RETRY.windowSeconds)}. That is ${retry.attempts} attempts at most, the last ${retry.window} after the first. After the last failed attempt the event is dropped for that webhook and ${c("lastError")} keeps the final error.`,
      ),
      table(["Attempt", "Wait before it", "Time since the first attempt"], webhookRetryTable()),
    ]),
    section("Schemas", [
      list([
        `[${WEBHOOKS_SCHEMA_PATH}](${WEBHOOKS_SCHEMA_PATH}): JSON Schema 2020-12 of every body. Each topic's event and params are under ${c("$defs")}.`,
        `[${API_PREFIX}/openapi.json](${API_PREFIX}/openapi.json): the OpenAPI 3.1 ${c("webhooks")} object, one entry per topic plus ${c(WEBHOOK_TEST_TOPIC)}.`,
      ]),
    ]),
  ],
};
