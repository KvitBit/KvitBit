import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import {
  AlertTopic,
  decodeAlertParams,
  isCorrectiveFiling,
  PersonalWebhookId,
  type TaxFilingType,
  TOPIC_DEFAULT_ENABLED,
  TOPIC_SCHEMAS,
  topicDefaultEnabled,
  WEBHOOK_TOPIC_EVENTS,
  WebhookDeliveryId,
} from "../src/index";

describe("decodeAlertParams", () => {
  test("decodes known v1 alert payloads", () => {
    const known = [
      {
        topic: "document.delivery_failed",
        params: {
          topic: "document.delivery_failed",
          version: 1,
          documentId: "doc_1",
          deliveryId: "del_1",
          documentNumber: "2026-001",
          reason: "bounced",
        },
      },
      {
        topic: "recurring.failed",
        params: {
          topic: "recurring.failed",
          version: 1,
          scheduleId: "sch_1",
          occurrence: "2026-04-01",
          reason: null,
        },
      },
      {
        topic: "export.failed",
        params: {
          topic: "export.failed",
          version: 1,
          exportId: "exp_1",
        },
      },
      {
        topic: "member.joined",
        params: {
          topic: "member.joined",
          version: 1,
          userId: "usr_1",
          role: "member",
        },
      },
      {
        topic: "workspace.api_key_created",
        params: {
          topic: "workspace.api_key_created",
          version: 1,
          apiKeyId: "key_1",
          name: "CI key",
        },
      },
      {
        topic: "carddav.server_unstable",
        params: {
          topic: "carddav.server_unstable",
          version: 1,
          serverId: "srv_1",
          serverName: "Nextcloud",
          consecutiveFailures: 3,
          reason: "timeout",
        },
      },
      {
        topic: "carddav.server_damaged",
        params: {
          topic: "carddav.server_damaged",
          version: 1,
          serverId: "srv_1",
          serverName: "Nextcloud",
          pausedScheduleCount: 2,
          reason: "auth_failed",
        },
      },
      {
        topic: "bank_payment.matched",
        params: {
          topic: "bank_payment.matched",
          version: 1,
          movementId: "mov_1",
          bankAccountId: "acc_1",
          targetKind: "document",
          targetId: "doc_1",
          targetLabel: "2026-0001",
          amount: "1000.00",
          currency: "CZK",
        },
      },
      {
        topic: "bank_payment.unmatched",
        params: {
          topic: "bank_payment.unmatched",
          version: 1,
          bankAccountId: "acc_1",
          movementId: "mov_2",
          inboundLogId: null,
          reason: "unmatched",
          amount: "500.00",
          currency: "CZK",
          variableSymbol: "123456",
        },
      },
      {
        topic: "bank_mail_feed.failed",
        params: {
          topic: "bank_mail_feed.failed",
          version: 1,
          bankAccountId: "acct_1",
          inboundLogId: "log_1",
          reason: "auth_rejected",
        },
      },
      {
        topic: "document.issued",
        params: {
          topic: "document.issued",
          version: 1,
          documentId: "doc_1",
          kind: "invoice",
          documentNumber: "2026-0001",
          currency: "CZK",
          grossAmount: "12100.00",
          contactName: "ACME s.r.o.",
        },
      },
      {
        topic: "document.cancelled",
        params: {
          topic: "document.cancelled",
          version: 1,
          documentId: "doc_1",
          kind: "invoice",
          documentNumber: "2026-0001",
          creditNoteId: "doc_2",
        },
      },
      {
        topic: "document.paid",
        params: {
          topic: "document.paid",
          version: 1,
          documentId: "doc_1",
          kind: "invoice",
          documentNumber: "2026-0001",
          currency: "CZK",
          grossAmount: "12100.00",
          paidAmount: "12100.00",
          settlement: "paid",
        },
      },
      {
        topic: "payment.recorded",
        params: {
          topic: "payment.recorded",
          version: 1,
          paymentId: "pay_1",
          targetKind: "document",
          targetId: "doc_1",
          documentNumber: "2026-0001",
          currency: "CZK",
          amount: "12100.00",
          method: "bank_transfer",
        },
      },
      {
        topic: "payment.removed",
        params: {
          topic: "payment.removed",
          version: 1,
          paymentId: "pay_1",
          targetKind: "expense",
          targetId: "exp_1",
          documentNumber: null,
          currency: "EUR",
          amount: "50.00",
        },
      },
      {
        topic: "expense.created",
        params: {
          topic: "expense.created",
          version: 1,
          expenseId: "exp_1",
          description: "Hosting",
          currency: "EUR",
          amount: "25.00",
          supplierName: "Hetzner",
        },
      },
      {
        topic: "expense.deleted",
        params: {
          topic: "expense.deleted",
          version: 1,
          expenseId: "exp_1",
          description: null,
          currency: null,
          amount: null,
        },
      },
      {
        topic: "contact.created",
        params: {
          topic: "contact.created",
          version: 1,
          contactId: "cnt_1",
          name: "ACME s.r.o.",
          ico: "12345678",
        },
      },
      {
        topic: "contact.updated",
        params: {
          topic: "contact.updated",
          version: 1,
          contactId: "cnt_1",
          name: "ACME Czech s.r.o.",
          ico: null,
        },
      },
    ] as const;

    expect(known).toHaveLength(AlertTopic.literals.length);
    for (const stored of known) {
      expect(decodeAlertParams(stored)).toEqual(stored.params);
      expect(Schema.is(TOPIC_SCHEMAS[stored.topic])(stored.params)).toBe(true);
    }
  });

  test("TOPIC_DEFAULT_ENABLED defaults operational topics on and business topics off", () => {
    const enabled = Arr.filter(AlertTopic.literals, (topic) => topicDefaultEnabled(topic));
    const disabled = Arr.filter(AlertTopic.literals, (topic) => !topicDefaultEnabled(topic));
    expect(enabled).toEqual([
      "document.delivery_failed",
      "recurring.failed",
      "export.failed",
      "member.joined",
      "workspace.api_key_created",
      "carddav.server_unstable",
      "carddav.server_damaged",
      "bank_payment.matched",
      "bank_payment.unmatched",
      "bank_mail_feed.failed",
    ]);
    expect(disabled).toEqual([
      "document.issued",
      "document.cancelled",
      "document.paid",
      "payment.recorded",
      "payment.removed",
      "expense.created",
      "expense.deleted",
      "contact.created",
      "contact.updated",
    ]);
    expect(Rec.keys(TOPIC_DEFAULT_ENABLED)).toEqual([...AlertTopic.literals]);
  });

  test("PersonalWebhookId and WebhookDeliveryId validate UUIDv7", () => {
    const uuid7 = "01936f3e-7b4c-7d2a-9f1e-3c5a7b9d1e2f";
    expect(Schema.is(PersonalWebhookId)(uuid7)).toBe(true);
    expect(Schema.is(WebhookDeliveryId)(uuid7)).toBe(true);
    expect(Schema.is(PersonalWebhookId)("not-a-uuid")).toBe(false);
    expect(Schema.is(WebhookDeliveryId)("01936f3e-7b4c-4d2a-9f1e-3c5a7b9d1e2f")).toBe(false);
  });

  test("falls back to UnknownAlertParams for unknown or malformed payloads", () => {
    const raw = { topic: "future.event", version: 99, extra: true };
    expect(decodeAlertParams({ topic: "future.event", params: raw })).toEqual({
      topic: "future.event",
      version: "unknown",
      raw,
    });
  });
});

describe("isCorrectiveFiling", () => {
  test("classifies D, E, N as corrective and B, O, R as non-corrective", () => {
    const corrective: ReadonlyArray<TaxFilingType> = ["D", "E", "N"];
    const regular: ReadonlyArray<TaxFilingType> = ["B", "O", "R"];

    expect(Arr.every(corrective, isCorrectiveFiling)).toBe(true);
    expect(Arr.some(regular, isCorrectiveFiling)).toBe(false);
  });
});

describe("WEBHOOK_TOPIC_EVENTS", () => {
  test("annotates every topic event and params field with PascalCase identifiers and descriptions", () => {
    const expectedIds = {
      "document.delivery_failed": "DocumentDeliveryFailed",
      "recurring.failed": "RecurringFailed",
      "export.failed": "ExportFailed",
      "member.joined": "MemberJoined",
      "workspace.api_key_created": "WorkspaceApiKeyCreated",
      "carddav.server_unstable": "CarddavServerUnstable",
      "carddav.server_damaged": "CarddavServerDamaged",
      "bank_payment.matched": "BankPaymentMatched",
      "bank_payment.unmatched": "BankPaymentUnmatched",
      "bank_mail_feed.failed": "BankMailFeedFailed",
      "document.issued": "DocumentIssued",
      "document.cancelled": "DocumentCancelled",
      "document.paid": "DocumentPaid",
      "payment.recorded": "PaymentRecorded",
      "payment.removed": "PaymentRemoved",
      "expense.created": "ExpenseCreated",
      "expense.deleted": "ExpenseDeleted",
      "contact.created": "ContactCreated",
      "contact.updated": "ContactUpdated",
    } as const;

    const topics = Rec.keys(expectedIds);
    for (const topic of topics) {
      const schema = WEBHOOK_TOPIC_EVENTS[topic];
      const eventAnnotations = SchemaAST.resolve(schema.ast);
      expect(eventAnnotations?.["identifier"]).toBe(`${expectedIds[topic]}Event`);

      const paramsField = Arr.findFirst(
        schema.ast.propertySignatures,
        (sig) => sig.name === "params",
      );
      expect(paramsField._tag).toBe("Some");
      if (paramsField._tag !== "Some") continue;

      const paramsAst = paramsField.value.type;
      const paramsAnnotations = SchemaAST.resolve(paramsAst);
      expect(paramsAnnotations?.["identifier"]).toBe(`${expectedIds[topic]}ParamsV1`);

      expect(paramsAst._tag).toBe("Objects");
      if (paramsAst._tag !== "Objects") continue;

      for (const field of paramsAst.propertySignatures) {
        if (field.name === "topic" || field.name === "version") continue;
        const fieldAnnotations = SchemaAST.resolve(field.type);
        expect(fieldAnnotations?.["description"]).toBeString();
        expect(String(fieldAnnotations?.["description"]).length).toBeGreaterThan(0);
      }
    }

    expect(Rec.keys(WEBHOOK_TOPIC_EVENTS).length).toBe(topics.length);
  });
});
