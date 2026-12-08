/**
 * Outbound workspace webhook bodies (ADR-0011): one event schema per Alert topic, discriminated
 * by `topic`, plus the `webhook.test` body. Core encodes every delivery with these schemas;
 * `@kvitbit/api-contract` publishes them as JSON Schema and renders the webhooks guide from
 * their field annotations, so a description here is public documentation.
 */
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import {
  AlertSeverity,
  type AlertTopic,
  ApiKeyCreatedV1,
  CarddavServerDamagedV1,
  CarddavServerUnstableV1,
  DocumentDeliveryFailedV1,
  ExportFailedV1,
  MemberJoinedV1,
  RecurringFailedV1,
} from "./notifications";

const eventId = Schema.String.annotate({
  description:
    "Event id. Every attempt and every subscribed webhook get the same id, also sent in `x-kvitbit-event-id`: deduplicate on it.",
});
const workspaceId = Schema.String.annotate({ description: "The workspace the event belongs to." });
const createdAt = Schema.String.annotate({
  description: "When the event happened, an ISO 8601 UTC timestamp.",
});

const WebhookResource = Schema.NullOr(
  Schema.Struct({
    type: Schema.String.annotate({ description: "Kind of record, for example `Document`." }),
    id: Schema.NullOr(Schema.String).annotate({ description: "The record's id." }),
  }),
).annotate({ description: "The record the event is about, or `null` when it names none." });

const severity = AlertSeverity.annotate({
  description: "How urgent the event is for the workspace.",
});

/** Each topic's params with public field descriptions; `evolve` keys are the domain fields. */
const TOPIC_PARAMS = {
  "document.delivery_failed": DocumentDeliveryFailedV1.mapFields(
    Struct.evolve({
      documentId: (s) => s.annotate({ description: "The document that could not be sent." }),
      deliveryId: (s) => s.annotate({ description: "The failed delivery of that document." }),
      documentNumber: (s) =>
        s.annotate({ description: "The document's number, or `null` when it has none." }),
      reason: (s) =>
        s.annotate({
          description: "Failure reason reported by the mail provider, or `null` when unknown.",
        }),
    }),
  ),
  "recurring.failed": RecurringFailedV1.mapFields(
    Struct.evolve({
      scheduleId: (s) => s.annotate({ description: "The recurring schedule." }),
      occurrence: (s) => s.annotate({ description: "The occurrence that could not be issued." }),
      reason: (s) => s.annotate({ description: "Failure reason, or `null` when unknown." }),
    }),
  ),
  "export.failed": ExportFailedV1.mapFields(
    Struct.evolve({ exportId: (s) => s.annotate({ description: "The data export that failed." }) }),
  ),
  "member.joined": MemberJoinedV1.mapFields(
    Struct.evolve({
      userId: (s) => s.annotate({ description: "The user who joined." }),
      role: (s) => s.annotate({ description: "Their workspace role." }),
    }),
  ),
  "workspace.api_key_created": ApiKeyCreatedV1.mapFields(
    Struct.evolve({
      apiKeyId: (s) => s.annotate({ description: "The new API key's id." }),
      name: (s) => s.annotate({ description: "The key's name." }),
    }),
  ),
  "carddav.server_unstable": CarddavServerUnstableV1.mapFields(
    Struct.evolve({
      serverId: (s) => s.annotate({ description: "The connected CardDAV address book." }),
      serverName: (s) => s.annotate({ description: "Its display name." }),
      consecutiveFailures: (s) => s.annotate({ description: "Failed sync runs in a row." }),
      reason: (s) => s.annotate({ description: "Failure code of the latest run." }),
    }),
  ),
  "carddav.server_damaged": CarddavServerDamagedV1.mapFields(
    Struct.evolve({
      serverId: (s) => s.annotate({ description: "The connected CardDAV address book." }),
      serverName: (s) => s.annotate({ description: "Its display name." }),
      pausedScheduleCount: (s) =>
        s.annotate({ description: "Sync schedules paused until the server is fixed." }),
      reason: (s) => s.annotate({ description: "Failure code of the latest run." }),
    }),
  ),
} as const;

/** When each topic is sent; the event schema's description. */
const TOPIC_DESCRIPTIONS = {
  "document.delivery_failed": "Emailing a document to its recipient failed.",
  "recurring.failed": "A recurring schedule could not issue a document.",
  "export.failed": "A data export failed.",
  "member.joined": "A user joined the workspace.",
  "workspace.api_key_created": "Someone created an API key in the workspace.",
  "carddav.server_unstable": "Syncing a connected CardDAV address book keeps failing.",
  "carddav.server_damaged":
    "A connected CardDAV address book has failed long enough that its sync schedules are paused.",
} as const satisfies { readonly [T in AlertTopic]: string };

const WORD_SEPARATOR = /[._]/;

const pascal = (topic: string): string =>
  Arr.join(Arr.map(Str.split(topic, WORD_SEPARATOR), Str.capitalize), "");

const eventOf = <T extends AlertTopic, P extends Schema.Top>(topic: T, params: P) =>
  Schema.Struct({
    eventId,
    workspaceId,
    topic: Schema.Literal(topic).annotate({ description: "The event topic." }),
    severity,
    params: params.annotate({
      identifier: `${pascal(topic)}ParamsV1`,
      title: `${topic} params, version 1`,
      description: "Topic data. `params.version` changes when a field changes meaning.",
    }),
    resource: WebhookResource,
    createdAt,
  }).annotate({
    identifier: `${pascal(topic)}Event`,
    title: `${topic} event`,
    description: TOPIC_DESCRIPTIONS[topic],
  });

/** One event schema per topic. */
export const WEBHOOK_TOPIC_EVENTS = {
  "document.delivery_failed": eventOf(
    "document.delivery_failed",
    TOPIC_PARAMS["document.delivery_failed"],
  ),
  "recurring.failed": eventOf("recurring.failed", TOPIC_PARAMS["recurring.failed"]),
  "export.failed": eventOf("export.failed", TOPIC_PARAMS["export.failed"]),
  "member.joined": eventOf("member.joined", TOPIC_PARAMS["member.joined"]),
  "workspace.api_key_created": eventOf(
    "workspace.api_key_created",
    TOPIC_PARAMS["workspace.api_key_created"],
  ),
  "carddav.server_unstable": eventOf(
    "carddav.server_unstable",
    TOPIC_PARAMS["carddav.server_unstable"],
  ),
  "carddav.server_damaged": eventOf(
    "carddav.server_damaged",
    TOPIC_PARAMS["carddav.server_damaged"],
  ),
} as const satisfies { readonly [T in AlertTopic]: Schema.Top };

/** A workspace event delivery, discriminated by `topic`. */
export const WebhookEvent = Schema.Union([
  WEBHOOK_TOPIC_EVENTS["document.delivery_failed"],
  WEBHOOK_TOPIC_EVENTS["recurring.failed"],
  WEBHOOK_TOPIC_EVENTS["export.failed"],
  WEBHOOK_TOPIC_EVENTS["member.joined"],
  WEBHOOK_TOPIC_EVENTS["workspace.api_key_created"],
  WEBHOOK_TOPIC_EVENTS["carddav.server_unstable"],
  WEBHOOK_TOPIC_EVENTS["carddav.server_damaged"],
]).annotate({ identifier: "WebhookEvent", title: "Workspace event" });
export type WebhookEvent = typeof WebhookEvent.Type;

export const WEBHOOK_TEST_TOPIC = "webhook.test";

/** The body of a test delivery: no severity, params or resource. */
export const WebhookTestEvent = Schema.Struct({
  eventId,
  workspaceId,
  topic: Schema.Literal(WEBHOOK_TEST_TOPIC).annotate({ description: "Always `webhook.test`." }),
  createdAt,
}).annotate({ identifier: "WebhookTestEvent", title: "Test event" });
export type WebhookTestEvent = typeof WebhookTestEvent.Type;

/** Any request body Kvitbit POSTs to a webhook. */
export const WebhookPayload = Schema.Union([WebhookEvent, WebhookTestEvent]).annotate({
  identifier: "WebhookPayload",
  title: "Kvitbit webhook payload",
});
