import { describe, expect, test } from "bun:test";
import { NotificationView } from "@kvitbit/api-contract";
import { BankMovementId, LOCALES, PushDeviceId, WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { translate } from "../../src/i18n";
import {
  markItemsRead,
  notificationChannels,
  notificationItem,
  notificationRoute,
  preferencePatch,
  preferenceRows,
  preferenceRowsFor,
  pushDeviceRows,
  pushTestText,
  setPreference,
  systemNoticeKey,
  systemNoticeText,
  unreadBadge,
  visibleSystemNotices,
} from "../../src/view-models";

const DOC = "0193a0b0-0000-7000-8000-000000000001";

const decodeView = Fn.flow(Schema.decodeUnknownEffect(NotificationView), Effect.runSync);
const decodeSlug = Fn.flow(Schema.decodeUnknownEffect(WorkspaceSlug), Effect.runSync);

interface Params {
  readonly [key: string]: string | number | null;
}

const view = (topic: string, params: Params, readAt: string | null = null): NotificationView =>
  decodeView({
    id: "0193a0b0-0000-7000-8000-0000000000aa",
    workspaceId: "0193a0b0-0000-7000-8000-0000000000bb",
    topic,
    severity: "warning",
    params,
    resource: null,
    readAt,
    createdAt: "2026-11-30T10:00:00Z",
  });

describe("notificationItem", () => {
  test("document delivery failure links to the document", () => {
    const item = notificationItem(
      view("document.delivery_failed", {
        topic: "document.delivery_failed",
        version: 1,
        documentId: DOC,
        deliveryId: "d",
        documentNumber: "2026-0001",
        reason: "bounced",
      }),
    );
    expect(item.unread).toBe(true);
    expect(item.body.key).toBe("notifications.topic.document.delivery_failed.bodyReason");
    expect(item.target._tag).toBe("Document");
  });

  test("every phase 1 topic renders in both locales", () => {
    const samples = [
      {
        topic: "recurring.failed",
        version: 1,
        scheduleId: "s",
        occurrence: "2026-12-01",
        reason: null,
      },
      { topic: "export.failed", version: 1, exportId: "e" },
      { topic: "member.joined", version: 1, userId: "u", role: "admin" },
      { topic: "workspace.api_key_created", version: 1, apiKeyId: "k", name: "CI" },
      {
        topic: "carddav.server_unstable",
        version: 1,
        serverId: "b",
        serverName: "NAS",
        consecutiveFailures: 4,
        reason: "server",
      },
      {
        topic: "carddav.server_damaged",
        version: 1,
        serverId: "b",
        serverName: "NAS",
        pausedScheduleCount: 2,
        reason: "server",
      },
      {
        topic: "bank_payment.matched",
        version: 1,
        movementId: DOC,
        bankAccountId: DOC,
        targetKind: "document",
        targetId: DOC,
        targetLabel: "2026-0001",
        amount: "1200",
        currency: "CZK",
      },
      {
        topic: "bank_payment.unmatched",
        version: 1,
        bankAccountId: DOC,
        movementId: DOC,
        inboundLogId: null,
        reason: "unmatched",
        amount: "500",
        currency: "CZK",
        variableSymbol: "20260002",
      },
    ];
    for (const p of samples) {
      const item = notificationItem(view(p.topic, p));
      for (const locale of ["en", "cs"] as const) {
        expect(translate(locale, item.title)).not.toContain("{");
        expect(translate(locale, item.body)).not.toContain("{");
      }
    }
  });

  test("an unknown topic falls back without dropping the row", () => {
    const item = notificationItem(view("future.topic", { x: 1 }, "2026-11-30T11:00:00Z"));
    expect(item.unread).toBe(false);
    expect(item.title.key).toBe("notifications.topic.unknown.title");
    expect(item.target).toEqual({ _tag: "Dashboard" });
  });

  test("routes resolve within the given workspace", () => {
    const ws = decodeSlug("acme");
    expect(notificationRoute({ target: { _tag: "Settings", section: "team" }, ws })).toEqual({
      _tag: "Settings",
      ws,
      section: "team",
    });
  });

  test("a CardDAV server alert names the server and links to address book settings with serverId", () => {
    const item = notificationItem(
      view("carddav.server_damaged", {
        topic: "carddav.server_damaged",
        version: 1,
        serverId: "book-1",
        serverName: "Office NAS",
        pausedScheduleCount: 2,
        reason: "server",
      }),
    );
    expect(item.target).toEqual({ _tag: "CarddavServer", serverId: "book-1" });
    expect(translate("en", item.body)).toBe(
      "Address book Office NAS stopped working. 2 recurring invoices were paused.",
    );
    expect(translate("cs", item.title)).toBe("Adresář je mimo provoz");
    const one = notificationItem(
      view("carddav.server_damaged", {
        topic: "carddav.server_damaged",
        version: 1,
        serverId: "book-1",
        serverName: "NAS",
        pausedScheduleCount: 1,
        reason: "server",
      }),
    );
    expect(translate("en", one.body)).toBe(
      "Address book NAS stopped working. 1 recurring invoice was paused.",
    );
    const ws = decodeSlug("acme");
    expect(notificationRoute({ target: item.target, ws })).toEqual({
      _tag: "Settings",
      ws,
      section: "addressBooks",
      serverId: "book-1",
    });
  });

  test("bank payment alerts link movements to detail and auth/parse failures to bank accounts", () => {
    const ws = decodeSlug("acme");
    const movementId = BankMovementId.make(DOC);
    const matched = notificationItem(
      view("bank_payment.matched", {
        topic: "bank_payment.matched",
        version: 1,
        movementId: DOC,
        bankAccountId: DOC,
        targetKind: "document",
        targetId: DOC,
        targetLabel: "2026-0042",
        amount: "1500",
        currency: "CZK",
      }),
    );
    expect(matched.target).toEqual({ _tag: "BankMovement", id: movementId });
    expect(notificationRoute({ target: matched.target, ws })).toEqual({
      _tag: "BankMovement",
      ws,
      id: movementId,
    });
    expect(translate("en", matched.body)).toContain("1500 CZK");
    expect(translate("en", matched.body)).toContain("2026-0042");

    const unmatched = notificationItem(
      view("bank_payment.unmatched", {
        topic: "bank_payment.unmatched",
        version: 1,
        bankAccountId: DOC,
        movementId: DOC,
        inboundLogId: null,
        reason: "ambiguous_match",
        amount: "990",
        currency: "CZK",
        variableSymbol: "123",
      }),
    );
    expect(notificationRoute({ target: unmatched.target, ws })).toEqual({
      _tag: "BankMovement",
      ws,
      id: movementId,
    });

    const authFailed = notificationItem(
      view("bank_payment.unmatched", {
        topic: "bank_payment.unmatched",
        version: 1,
        bankAccountId: DOC,
        movementId: null,
        inboundLogId: DOC,
        reason: "auth_rejected",
        amount: null,
        currency: null,
        variableSymbol: null,
      }),
    );
    expect(authFailed.title.key).toBe("notifications.topic.bank_payment.auth_rejected.title");
    expect(notificationRoute({ target: authFailed.target, ws })).toEqual({
      _tag: "Settings",
      ws,
      section: "bankAccounts",
    });

    const parseFailed = notificationItem(
      view("bank_payment.unmatched", {
        topic: "bank_payment.unmatched",
        version: 1,
        bankAccountId: DOC,
        movementId: null,
        inboundLogId: DOC,
        reason: "unparseable",
        amount: null,
        currency: null,
        variableSymbol: null,
      }),
    );
    expect(parseFailed.title.key).toBe("notifications.topic.bank_payment.parse_failed.title");
    expect(notificationRoute({ target: parseFailed.target, ws })).toEqual({
      _tag: "Settings",
      ws,
      section: "bankAccounts",
    });
  });

  test("markItemsRead", () => {
    const item = notificationItem(view("x", {}));
    expect(markItemsRead({ items: [item], id: "all" })[0]?.unread).toBe(false);
  });
});

test("unreadBadge caps at 99+", () => {
  expect(unreadBadge(0)).toBeUndefined();
  expect(unreadBadge(7)).toBe("7");
  expect(unreadBadge(99)).toBe("99");
  expect(unreadBadge(100)).toBe("99+");
});

describe("preferences", () => {
  const rows = preferenceRows({
    preferences: [
      {
        topic: "document.delivery_failed",
        channel: "in_app",
        enabled: true,
        mandatory: true,
        digestMode: "instant",
      },
      {
        topic: "member.joined",
        channel: "email",
        enabled: false,
        mandatory: false,
        digestMode: "instant",
      },
    ],
    timeZone: "Europe/Prague",
    quietHours: { enabled: false, start: "22:00", end: "07:00" },
  });

  test("rows cover every topic and lock the mandatory cell", () => {
    expect(rows).toHaveLength(10);
    expect(rows[0]?.cells[1]).toMatchObject({ channel: "in_app", locked: true });
    expect(rows[3]?.cells[0]).toMatchObject({ channel: "email", enabled: false });
  });

  test("a locked cell yields no patch and ignores local toggles", () => {
    const locked = {
      rows,
      topic: "document.delivery_failed",
      channel: "in_app",
      enabled: false,
    } as const;
    expect(preferencePatch(locked)).toEqual(Option.none());
    expect(setPreference(locked)[0]?.cells[1]?.enabled).toBe(true);
    const open = { rows, topic: "member.joined", channel: "email", enabled: true } as const;
    expect(Option.getOrUndefined(preferencePatch(open))?.preferences).toEqual([
      { topic: "member.joined", channel: "email", enabled: true },
    ]);
    expect(Arr.length(setPreference(open))).toBe(10);
  });
});

test("dismissed system notices stay hidden until their version changes", () => {
  const n = {
    id: "n1",
    version: "a1b2c3d4e5f60708",
    dismissible: true,
    severity: "info" as const,
    text: { cs: "Údržba", en: "Maintenance" },
  };
  expect(systemNoticeKey(n)).toBe("n1:a1b2c3d4e5f60708");
  const dismissed = new Set([systemNoticeKey(n)]);
  expect(visibleSystemNotices({ notices: [n], dismissed })).toHaveLength(0);
  const changed = { ...n, version: "1122334455667788", text: { ...n.text, en: "Other" } };
  expect(visibleSystemNotices({ notices: [changed], dismissed })).toHaveLength(1);
});

test("system notice text: uses direct locale translation when present, else falls back to cs (for sk) or en", () => {
  const bilingual = {
    id: "n1",
    version: "a1b2c3d4e5f60708",
    dismissible: true,
    severity: "info" as const,
    text: { cs: "Údržba", en: "Maintenance" },
  };
  expect(Arr.map(LOCALES, (locale) => systemNoticeText({ notice: bilingual, locale }))).toEqual(
    Arr.map(LOCALES, (locale) => (locale === "cs" || locale === "sk" ? "Údržba" : "Maintenance")),
  );

  const full = {
    id: "n2",
    version: "0011223344556677",
    dismissible: true,
    severity: "info" as const,
    text: {
      cs: "Údržba",
      en: "Maintenance",
      pl: "Konserwacja",
      sk: "Údržba systému",
      uk: "Технічні роботи",
      vi: "Bảo trì",
    },
  };
  expect(Arr.map(LOCALES, (locale) => systemNoticeText({ notice: full, locale }))).toEqual([
    "Údržba",
    "Maintenance",
    "Konserwacja",
    "Údržba systému",
    "Технічні роботи",
    "Bảo trì",
  ]);

  const dismissed = new Set([systemNoticeKey(full)]);
  expect(visibleSystemNotices({ notices: [full], dismissed })).toHaveLength(0);
  const updatedPl = {
    ...full,
    version: "8899aabbccddeeff",
    text: { ...full.text, pl: "Przerwa techniczna" },
  };
  expect(visibleSystemNotices({ notices: [updatedPl], dismissed })).toHaveLength(1);
});

describe("push channel and devices", () => {
  test("adds the push column only when push is enabled", () => {
    expect(notificationChannels(false)).toEqual(["email", "in_app"]);
    expect(notificationChannels(true)).toEqual(["email", "in_app", "push"]);
    const rows = preferenceRowsFor({
      prefs: {
        preferences: [
          {
            topic: "member.joined",
            channel: "push",
            enabled: false,
            mandatory: false,
            digestMode: "instant",
          },
        ],
        timeZone: "Europe/Prague",
        quietHours: { enabled: false, start: "22:00", end: "07:00" },
      },
      channels: notificationChannels(true),
    });
    const joined = Option.getOrUndefined(Arr.findFirst(rows, (r) => r.topic === "member.joined"));
    expect(Arr.map(joined?.cells ?? [], (c) => [c.channel, c.enabled])).toEqual([
      ["email", true],
      ["in_app", true],
      ["push", false],
    ]);
    expect(translate("cs", joined?.cells[2]?.label ?? { key: "common.action.retry" })).toBe("Push");
    const toggle = { rows, topic: "member.joined", channel: "push", enabled: true } as const;
    expect(preferencePatch(toggle)).toEqual(
      Option.some({ preferences: [{ topic: "member.joined", channel: "push", enabled: true }] }),
    );
  });

  test("lists devices most recently seen first with platform labels", () => {
    const id = (n: number) => PushDeviceId.make(`0190a0a0-0000-7000-8000-00000000000${n}`);
    const rows = pushDeviceRows([
      {
        id: id(1),
        platform: "web_push",
        deviceLabel: "Firefox",
        lastSeenAt: "2026-11-01T10:00:00Z",
      },
      {
        id: id(2),
        platform: "ios_apns",
        deviceLabel: "iPhone",
        lastSeenAt: "2026-11-20T10:00:00Z",
      },
    ]);
    expect(Arr.map(rows, (r) => r.label)).toEqual(["iPhone", "Firefox"]);
    expect(Arr.map(rows, (r) => translate("en", r.platform))).toEqual(["iOS", "Browser"]);
    expect(pushDeviceRows([])).toEqual([]);
    expect(translate("en", pushTestText(true))).toBe("Test push sent.");
    expect(translate("cs", pushTestText(false))).toBe("Zkušební push se nepodařilo doručit.");
  });
});
