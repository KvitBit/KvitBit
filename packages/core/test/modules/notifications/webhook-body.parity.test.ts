/**
 * The bodies core sends decode with the public schemas `@kvitbit/domain` exports (and
 * `@kvitbit/api-contract` publishes as JSON Schema): one sample event per Alert topic, the
 * `webhook.test` body, and the passthrough for a stored event from a newer build.
 */
import { describe, expect, test } from "bun:test";
import {
  type AlertParams,
  AlertTopic,
  WEBHOOK_TOPIC_EVENTS,
  WebhookEvent,
  WebhookTestEvent,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { AlertEventRecord } from "../../../src/modules/notifications/record";
import { testWebhookBody, webhookBody } from "../../../src/modules/notifications/webhook-steps";

const PARAMS: { readonly [T in AlertTopic]: Extract<AlertParams, { readonly topic: T }> } = {
  "document.delivery_failed": {
    topic: "document.delivery_failed",
    version: 1,
    documentId: "doc-1",
    deliveryId: "del-1",
    documentNumber: null,
    reason: "bounced",
  },
  "recurring.failed": {
    topic: "recurring.failed",
    version: 1,
    scheduleId: "sch-1",
    occurrence: "2026-12-01",
    reason: null,
  },
  "export.failed": { topic: "export.failed", version: 1, exportId: "exp-1" },
  "member.joined": { topic: "member.joined", version: 1, userId: "usr-1", role: "admin" },
  "workspace.api_key_created": {
    topic: "workspace.api_key_created",
    version: 1,
    apiKeyId: "key-1",
    name: "CI",
  },
  "carddav.server_unstable": {
    topic: "carddav.server_unstable",
    version: 1,
    serverId: "srv-1",
    serverName: "Office",
    consecutiveFailures: 3,
    reason: "timeout",
  },
  "carddav.server_damaged": {
    topic: "carddav.server_damaged",
    version: 1,
    serverId: "srv-1",
    serverName: "Office",
    pausedScheduleCount: 2,
    reason: "refused",
  },
  "bank_payment.matched": {
    topic: "bank_payment.matched",
    version: 1,
    movementId: "mov-1",
    bankAccountId: "acc-1",
    targetKind: "document",
    targetId: "doc-1",
    targetLabel: "2026-0001",
    amount: "1000.00",
    currency: "CZK",
  },
  "bank_payment.unmatched": {
    topic: "bank_payment.unmatched",
    version: 1,
    bankAccountId: "acc-1",
    movementId: "mov-2",
    inboundLogId: null,
    reason: "unmatched",
    amount: "500.00",
    currency: "CZK",
    variableSymbol: "123456",
  },
  "bank_mail_feed.failed": {
    topic: "bank_mail_feed.failed",
    version: 1,
    bankAccountId: "acc-1",
    inboundLogId: "log-1",
    reason: "auth_rejected",
  },
  "document.issued": {
    topic: "document.issued",
    version: 1,
    documentId: "doc-1",
    kind: "invoice",
    documentNumber: "2026-0001",
    currency: "CZK",
    grossAmount: "1210",
    contactName: "Acme s.r.o.",
  },
  "document.cancelled": {
    topic: "document.cancelled",
    version: 1,
    documentId: "doc-1",
    kind: "invoice",
    documentNumber: "2026-0001",
    creditNoteId: "doc-2",
  },
  "document.paid": {
    topic: "document.paid",
    version: 1,
    documentId: "doc-1",
    kind: "invoice",
    documentNumber: "2026-0001",
    currency: "CZK",
    grossAmount: "1210",
    paidAmount: "1210",
    settlement: "paid",
  },
  "payment.recorded": {
    topic: "payment.recorded",
    version: 1,
    paymentId: "pay-1",
    targetKind: "document",
    targetId: "doc-1",
    documentNumber: "2026-0001",
    currency: "CZK",
    amount: "1210",
    method: "bank_transfer",
  },
  "payment.removed": {
    topic: "payment.removed",
    version: 1,
    paymentId: "pay-1",
    targetKind: "document",
    targetId: "doc-1",
    documentNumber: "2026-0001",
    currency: "CZK",
    amount: "1210",
  },
  "expense.created": {
    topic: "expense.created",
    version: 1,
    expenseId: "exp-1",
    description: "Hosting",
    currency: "CZK",
    amount: "500",
    supplierName: "Cloud s.r.o.",
  },
  "expense.deleted": {
    topic: "expense.deleted",
    version: 1,
    expenseId: "exp-1",
    description: "Hosting",
    currency: "CZK",
    amount: "500",
  },
  "contact.created": {
    topic: "contact.created",
    version: 1,
    contactId: "con-1",
    name: "Acme s.r.o.",
    ico: "12345678",
  },
  "contact.updated": {
    topic: "contact.updated",
    version: 1,
    contactId: "con-1",
    name: "Acme s.r.o.",
    ico: "12345678",
  },
};

/** Params as stored: a known version, or a shape from a newer build. */
type StoredParams = AlertParams | Readonly<Record<string, Schema.Json>>;

const storedEvent = (topic: string, params: StoredParams, resource: boolean) =>
  Schema.decodeEffect(AlertEventRecord)({
    id: "0193a1c2-7d4e-7b51-9f0a-2c6e8d4b1a37",
    workspaceId: "0192f6b0-3c1d-7e2a-8b4f-5a6c7d8e9f01",
    revision: 1,
    topic,
    severity: "warning",
    actorUserId: null,
    params,
    resourceType: resource ? "Document" : null,
    resourceId: resource ? "doc-1" : null,
    dedupeKey: "k",
    status: "fanned_out",
    workflowAttempt: 0,
    updatedAt: "2026-12-08T09:30:00.000Z",
    createdAt: "2026-12-08T09:30:00.000Z",
  });

const bodyOf = (topic: string, params: StoredParams, resource: boolean) =>
  Effect.flatMap(storedEvent(topic, params, resource), webhookBody);

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));
const decodeObject = Schema.decodeUnknownEffect(JsonObject);
const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(WebhookEvent));
const decodeTest = Schema.decodeUnknownEffect(Schema.fromJsonString(WebhookTestEvent));
const sortedKeys = (fields: Readonly<Record<string, Schema.Json | Schema.Top>>) =>
  Arr.sort(Rec.keys(fields), Order.String);

describe("webhook body parity", () => {
  test.each(AlertTopic.literals)("core's %s body decodes with the topic's public schema", (topic) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const body = yield* bodyOf(topic, PARAMS[topic], true);
        const event = yield* decodeEvent(body);
        expect(event.topic).toBe(topic);
        expect(event.params).toEqual(PARAMS[topic]);
        expect(event.resource).toEqual({ type: "Document", id: "doc-1" });
        expect(Schema.is(WEBHOOK_TOPIC_EVENTS[topic])(event)).toBe(true);
        // The wire body has exactly the schema's fields.
        const sent = yield* decodeObject(body);
        expect(sortedKeys(sent)).toEqual(sortedKeys(WEBHOOK_TOPIC_EVENTS[topic].fields));
      }),
    ),
  );

  test("an event without a resource sends `resource: null`", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const body = yield* bodyOf("export.failed", PARAMS["export.failed"], false);
        const event = yield* decodeEvent(body);
        expect(event.resource).toBeNull();
      }),
    ));

  test("a stored event from a newer build goes out unchanged instead of failing", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const params = { topic: "invoice.paid", version: 1, documentId: "doc-1" };
        const body = yield* bodyOf("invoice.paid", params, true);
        const sent = yield* decodeObject(body);
        expect(sent).toMatchObject({ topic: "invoice.paid", params });
        expect(Schema.is(WebhookEvent)(sent)).toBe(false);
      }),
    ));

  test.each([
    ["a newer topic", "invoice.paid", { topic: "invoice.paid", version: 1 }, "Warn"],
    ["a newer params version", "export.failed", { topic: "export.failed", version: 2 }, "Warn"],
    [
      "known params that do not match",
      "export.failed",
      { topic: "export.failed", version: 1 },
      "Error",
    ],
  ] as const)("an untyped send of %s logs at %s", (_, topic, params, level) => {
    const levels: Array<string> = [];
    const logger = Logger.make((options) => {
      levels.push(options.logLevel);
    });
    return Effect.runPromise(
      bodyOf(topic, params, true).pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.map(() => expect(levels).toEqual([level])),
      ),
    );
  });

  test("the test body decodes with the public webhook.test schema", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fields = {
          eventId: "evt-1",
          workspaceId: "ws-1",
          createdAt: "2026-12-08T09:30:00.000Z",
        };
        const body = yield* testWebhookBody(fields);
        const decoded = yield* decodeTest(body);
        const sent = yield* decodeObject(body);
        expect(decoded).toEqual({ ...fields, topic: "webhook.test" });
        expect(sortedKeys(sent)).toEqual(sortedKeys(WebhookTestEvent.fields));
      }),
    ));
});
