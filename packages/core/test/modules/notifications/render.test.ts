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
});
