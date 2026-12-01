import { describe, expect, test } from "bun:test";
import { renderAlert } from "../../../src/modules/notifications";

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
