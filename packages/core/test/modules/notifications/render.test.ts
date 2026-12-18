import { describe, expect, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import { renderAlert } from "../../../src/modules/notifications";
import { renderDigest, renderPush } from "../../../src/modules/notifications/render";

const server = { version: 1, serverId: "book-1", serverName: "<NAS>", reason: "server" } as const;

describe("renderAlert for CardDAV server topics", () => {
  test("unstable names the server in both locales and escapes it in HTML", () => {
    const params = { topic: "carddav.server_unstable", ...server, consecutiveFailures: 4 };
    const en = renderAlert({ topic: params.topic, params, locale: "en" });
    expect(en.subject).toBe("Address book <NAS> keeps failing to respond.");
    expect(en.html).toBe("<p>Address book &#60;NAS&#62; keeps failing to respond.</p>");
    expect(renderAlert({ topic: params.topic, params, locale: "cs" }).text).toBe(
      "Adresář <NAS> je opakovaně nedostupný.",
    );
  });

  test("damaged says recurring invoices were paused", () => {
    const params = { topic: "carddav.server_damaged", ...server, pausedScheduleCount: 2 };
    expect(renderAlert({ topic: params.topic, params, locale: "en" }).text).toBe(
      "Address book <NAS> is down; recurring invoices that use it were paused.",
    );
    expect(renderAlert({ topic: params.topic, params, locale: "cs" }).text).toContain(
      "pozastavena",
    );
  });

  test("a payload missing its fields renders generically", () => {
    const params = { topic: "carddav.server_damaged", version: 1 };
    expect(renderAlert({ topic: params.topic, params, locale: "en" }).text).toBe(
      "New alert in Kvitbit.",
    );
  });
});

describe("alert copy in every Locale", () => {
  const NEW_LOCALES = ["pl", "sk", "uk", "vi"] as const;
  const delivery = {
    version: 1,
    documentId: "doc-1",
    deliveryId: "del-1",
    documentNumber: "2026-0007",
    reason: null,
  } as const;
  const ALERTS = [
    { topic: "document.delivery_failed", params: delivery },
    { topic: "recurring.failed", params: {} },
    { topic: "export.failed", params: {} },
    { topic: "member.joined", params: {} },
    { topic: "workspace.api_key_created", params: {} },
    { topic: "carddav.server_unstable", params: { ...server, consecutiveFailures: 4 } },
    { topic: "carddav.server_damaged", params: { ...server, pausedScheduleCount: 2 } },
    { topic: "something.new", params: {} },
  ] as const;

  test("every topic renders a translated line, never the English one", () => {
    for (const { topic, params } of ALERTS) {
      const en = renderAlert({ topic, params: { topic, ...params }, locale: "en" }).text;
      for (const locale of NEW_LOCALES) {
        const text = renderAlert({ topic, params: { topic, ...params }, locale }).text;
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toBe(en);
      }
    }
  });

  test("names keep their place in each language", () => {
    const params = { topic: "carddav.server_unstable", ...server, consecutiveFailures: 4 };
    expect(renderAlert({ topic: params.topic, params, locale: "pl" }).text).toBe(
      "Książka adresowa <NAS> wielokrotnie nie odpowiada.",
    );
    const failed = { topic: "document.delivery_failed", ...delivery };
    expect(renderAlert({ topic: failed.topic, params: failed, locale: "uk" }).text).toBe(
      "Не вдалося надіслати документ 2026-0007.",
    );
  });

  test("push titles and digest subjects exist for every Locale", () => {
    const titles = EffectArray.map(
      LOCALES,
      (locale) =>
        renderPush({ topic: "document.delivery_failed", severity: "warning", locale }).title,
    );
    expect(new Set(titles).size).toBe(LOCALES.length);
    for (const kind of ["daily", "weekly"] as const) {
      const subjects = EffectArray.map(
        LOCALES,
        (locale) => renderDigest({ kind, locale, items: [] }).subject,
      );
      expect(new Set(subjects).size).toBe(LOCALES.length);
    }
    expect(
      renderPush({ topic: "document.delivery_failed", severity: "info", locale: "vi" }),
    ).toEqual({ title: "Kvitbit", body: "Không thể gửi chứng từ." });
  });

  test("all 9 business topics translate across all 6 locales and keep push copy strictly PII-free", () => {
    const BUSINESS = [
      {
        topic: "document.issued",
        params: {
          version: 1,
          documentId: "d1",
          kind: "invoice",
          documentNumber: "2026-9999",
          currency: "CZK",
          grossAmount: "42000",
          contactName: "Secret Buyer s.r.o.",
        },
      },
      {
        topic: "document.cancelled",
        params: {
          version: 1,
          documentId: "d1",
          kind: "invoice",
          documentNumber: "2026-9999",
          creditNoteId: null,
        },
      },
      {
        topic: "document.paid",
        params: {
          version: 1,
          documentId: "d1",
          kind: "invoice",
          documentNumber: "2026-9999",
          currency: "CZK",
          grossAmount: "42000",
          paidAmount: "42000",
          settlement: "paid",
        },
      },
      {
        topic: "payment.recorded",
        params: {
          version: 1,
          paymentId: "p1",
          targetKind: "document",
          targetId: "d1",
          documentNumber: "2026-9999",
          currency: "CZK",
          amount: "42000",
          method: "bank_transfer",
        },
      },
      {
        topic: "payment.removed",
        params: {
          version: 1,
          paymentId: "p1",
          targetKind: "document",
          targetId: "d1",
          documentNumber: "2026-9999",
          currency: "CZK",
          amount: "42000",
        },
      },
      {
        topic: "expense.created",
        params: {
          version: 1,
          expenseId: "e1",
          description: "Private Laptop",
          currency: "CZK",
          amount: "42000",
          supplierName: "Secret Supplier",
        },
      },
      {
        topic: "expense.deleted",
        params: {
          version: 1,
          expenseId: "e1",
          description: "Private Laptop",
          currency: "CZK",
          amount: "42000",
        },
      },
      {
        topic: "contact.created",
        params: { version: 1, contactId: "c1", name: "Secret Buyer s.r.o.", ico: "12345678" },
      },
      {
        topic: "contact.updated",
        params: { version: 1, contactId: "c1", name: "Secret Buyer s.r.o.", ico: "12345678" },
      },
    ] as const;

    for (const { topic, params } of BUSINESS) {
      const en = renderAlert({ topic, params: { topic, ...params }, locale: "en" }).text;
      const pushEn = renderPush({ topic, severity: "info", locale: "en" }).body;
      for (const locale of NEW_LOCALES) {
        const text = renderAlert({ topic, params: { topic, ...params }, locale }).text;
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toBe(en);
        const push = renderPush({ topic, severity: "info", locale }).body;
        expect(push.length).toBeGreaterThan(0);
        expect(push).not.toBe(pushEn);
        // PII-free push invariant (ADR-0010): no names, numbers, or amounts.
        expect(push).not.toContain("Secret Buyer");
        expect(push).not.toContain("2026-9999");
        expect(push).not.toContain("42000");
        expect(push).not.toContain("Private Laptop");
      }
    }
  });

  test("bank_payment topics translate across all 6 locales, keep push PII-free, and fall back on unknown payloads", () => {
    const matched = {
      topic: "bank_payment.matched",
      params: {
        topic: "bank_payment.matched",
        version: 1,
        movementId: "m1",
        bankAccountId: "ba1",
        amount: "15000",
        currency: "CZK",
        targetKind: "document",
        targetId: "d1",
        targetLabel: "2026-0042",
      },
    } as const;
    const unmatched = {
      topic: "bank_payment.unmatched",
      params: {
        topic: "bank_payment.unmatched",
        version: 1,
        bankAccountId: "ba1",
        movementId: "m2",
        inboundLogId: "log1",
        amount: "9876",
        currency: "EUR",
        variableSymbol: "20260042",
        reason: "no_match",
      },
    } as const;
    const authRejected = {
      topic: "bank_payment.unmatched",
      params: {
        topic: "bank_payment.unmatched",
        version: 1,
        bankAccountId: "ba1",
        movementId: null,
        inboundLogId: "log2",
        amount: null,
        currency: null,
        variableSymbol: null,
        reason: "auth_rejected",
      },
    } as const;

    expect(renderAlert({ topic: matched.topic, params: matched.params, locale: "en" }).text).toBe(
      "Bank payment 15000 CZK was automatically matched 2026-0042.",
    );
    expect(
      renderAlert({ topic: unmatched.topic, params: unmatched.params, locale: "en" }).text,
    ).toBe("A bank movement (9876 EUR) requires manual review.");
    expect(
      renderAlert({ topic: authRejected.topic, params: authRejected.params, locale: "en" }).text,
    ).toBe("An inbound bank email failed SPF/DKIM verification.");

    for (const item of [matched, unmatched, authRejected]) {
      const en = renderAlert({ topic: item.topic, params: item.params, locale: "en" }).text;
      const pushEn = renderPush({ topic: item.topic, severity: "info", locale: "en" }).body;
      for (const locale of NEW_LOCALES) {
        const text = renderAlert({ topic: item.topic, params: item.params, locale }).text;
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toBe(en);
        const push = renderPush({ topic: item.topic, severity: "info", locale }).body;
        expect(push.length).toBeGreaterThan(0);
        expect(push).not.toBe(pushEn);
        expect(push).not.toContain("15000");
        expect(push).not.toContain("2026-0042");
        expect(push).not.toContain("9876");
      }
      expect(renderAlert({ topic: item.topic, params: { version: 99 }, locale: "en" }).text).toBe(
        "New alert in Kvitbit.",
      );
    }
  });
});
