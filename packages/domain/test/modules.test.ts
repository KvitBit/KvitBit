import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as SchemaAST from "effect/SchemaAST";
import {
  decodeAlertParams,
  isCorrectiveFiling,
  type TaxFilingType,
  WEBHOOK_TOPIC_EVENTS,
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
    ] as const;

    for (const stored of known) {
      expect(decodeAlertParams(stored)).toEqual(stored.params);
    }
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
