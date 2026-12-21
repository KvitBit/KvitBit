import { describe, expect, test } from "bun:test";
import { NotificationView } from "@kvitbit/api-contract";
import {
  AlertTopic,
  BankMovementId,
  ContactId,
  ExpenseId,
  LOCALES,
  PushDeviceId,
  topicDefaultEnabled,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { translate } from "../../src/i18n";
import {
  BUSINESS_ALERT_TOPICS,
  markItemsRead,
  NOTIFICATION_TOPICS,
  notificationChannels,
  notificationItem,
  notificationRoute,
  OPERATIONAL_ALERT_TOPICS,
  preferencePatch,
  preferenceRows,
  preferenceRowsFor,
  pushDeviceRows,
  pushTestText,
  setPreference,
  systemNoticeKey,
  systemNoticeText,
  topicLabel,
  unreadBadge,
  visibleSystemNotices,
} from "../../src/view-models";

const DOC = "0193a0b0-0000-7000-8000-000000000001";
const EXP = "0193a0b0-0000-7000-8000-000000000002";
const CONTACT = "0193a0b0-0000-7000-8000-000000000003";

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

  test("all 18 alert topics render cleanly in every locale", () => {
    const samples: ReadonlyArray<Params & { readonly topic: string }> = [
      {
        topic: "document.delivery_failed",
        version: 1,
        documentId: DOC,
        deliveryId: "d",
        documentNumber: "2026-0001",
        reason: null,
      },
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
      {
        topic: "bank_mail_feed.failed",
        version: 1,
        bankAccountId: "acct-1",
        inboundLogId: "log-1",
        reason: "auth_rejected",
      },
      {
        topic: "document.issued",
        version: 1,
        documentId: DOC,
        kind: "invoice",
        documentNumber: "2026-0042",
        currency: "CZK",
        grossAmount: "12100.00",
        contactName: "Acme s.r.o.",
      },
      {
        topic: "document.cancelled",
        version: 1,
        documentId: DOC,
        kind: "invoice",
        documentNumber: "2026-0042",
        creditNoteId: null,
      },
      {
        topic: "document.paid",
        version: 1,
        documentId: DOC,
        kind: "invoice",
        documentNumber: "2026-0042",
        currency: "CZK",
        grossAmount: "12100.00",
        paidAmount: "12100.00",
        settlement: "paid",
      },
      {
        topic: "payment.recorded",
        version: 1,
        paymentId: "p1",
        targetKind: "document",
        targetId: DOC,
        documentNumber: "2026-0042",
        currency: "CZK",
        amount: "12100.00",
        method: "bank_transfer",
      },
      {
        topic: "payment.removed",
        version: 1,
        paymentId: "p1",
        targetKind: "expense",
        targetId: EXP,
        documentNumber: null,
        currency: "EUR",
        amount: "50.00",
      },
      {
        topic: "expense.created",
        version: 1,
        expenseId: EXP,
        description: "Office supplies",
        currency: "CZK",
        amount: "890.00",
        supplierName: "Paper Co.",
      },
      {
        topic: "expense.deleted",
        version: 1,
        expenseId: EXP,
        description: null,
        currency: null,
        amount: null,
      },
      {
        topic: "contact.created",
        version: 1,
        contactId: CONTACT,
        name: "Acme s.r.o.",
        ico: "12345678",
      },
      {
        topic: "contact.updated",
        version: 1,
        contactId: CONTACT,
        name: "Acme s.r.o.",
        ico: null,
      },
    ];
    expect(Arr.map(samples, (s) => s.topic)).toEqual([...AlertTopic.literals]);
    for (const p of samples) {
      const item = notificationItem(view(p.topic, p));
      for (const locale of LOCALES) {
        expect(translate(locale, item.title)).not.toContain("{");
        expect(translate(locale, item.body)).not.toContain("{");
      }
    }
    for (const topic of AlertTopic.literals) {
      for (const locale of LOCALES) {
        expect(translate(locale, topicLabel(topic))).not.toContain("account.notifications");
      }
    }
  });

  test("business topic targets resolve to document, expense, expenses, contact and contacts routes", () => {
    const ws = decodeSlug("acme");
    const expenseItem = notificationItem(
      view("expense.created", {
        topic: "expense.created",
        version: 1,
        expenseId: EXP,
        description: null,
        currency: null,
        amount: null,
        supplierName: null,
      }),
    );
    expect(expenseItem.target).toEqual({ _tag: "Expense", id: ExpenseId.make(EXP) });
    expect(notificationRoute({ target: expenseItem.target, ws })).toEqual({
      _tag: "Expense",
      ws,
      id: ExpenseId.make(EXP),
      mode: "view",
    });

    const deletedExpense = notificationItem(
      view("expense.deleted", {
        topic: "expense.deleted",
        version: 1,
        expenseId: EXP,
        description: "Receipt",
        currency: "CZK",
        amount: "100.00",
      }),
    );
    expect(deletedExpense.target).toEqual({ _tag: "Expenses" });
    expect(notificationRoute({ target: deletedExpense.target, ws })).toEqual({
      _tag: "Expenses",
      ws,
      query: {},
    });

    const contactItem = notificationItem(
      view("contact.created", {
        topic: "contact.created",
        version: 1,
        contactId: CONTACT,
        name: "Acme",
        ico: null,
      }),
    );
    expect(contactItem.target).toEqual({ _tag: "Contact", id: ContactId.make(CONTACT) });
    expect(notificationRoute({ target: contactItem.target, ws })).toEqual({
      _tag: "Contact",
      ws,
      id: ContactId.make(CONTACT),
      mode: "view",
    });

    const invalidContact = notificationItem(
      view("contact.updated", {
        topic: "contact.updated",
        version: 1,
        contactId: "not-a-uuid",
        name: "Acme",
        ico: null,
      }),
    );
    expect(invalidContact.target).toEqual({ _tag: "Contacts" });
    expect(notificationRoute({ target: invalidContact.target, ws })).toEqual({
      _tag: "Contacts",
      ws,
      query: {},
    });

    const invalidExpensePayment = notificationItem(
      view("payment.recorded", {
        topic: "payment.recorded",
        version: 1,
        paymentId: "p1",
        targetKind: "expense",
        targetId: "bad-id",
        documentNumber: null,
        currency: "CZK",
        amount: "50.00",
        method: "cash",
      }),
    );
    expect(invalidExpensePayment.target).toEqual({ _tag: "Expenses" });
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

  test("rows cover all 19 topics, lock mandatory cells, and default the 9 business topics off", () => {
    expect(rows).toHaveLength(NOTIFICATION_TOPICS.length);
    expect(NOTIFICATION_TOPICS).toHaveLength(19);
    expect(OPERATIONAL_ALERT_TOPICS).toHaveLength(10);
    expect(BUSINESS_ALERT_TOPICS).toHaveLength(9);
    expect(rows[0]?.cells[1]).toMatchObject({ channel: "in_app", locked: true });
    expect(rows[3]?.cells[0]).toMatchObject({ channel: "email", enabled: false });
    for (const row of rows) {
      if (row.topic === "member.joined" || row.topic === "document.delivery_failed") continue;
      const expectedDefault = topicDefaultEnabled(row.topic);
      for (const cell of row.cells) {
        expect(cell.enabled).toBe(expectedDefault);
      }
    }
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
    expect(Arr.length(setPreference(open))).toBe(19);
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

describe("push and personal webhook channels and devices", () => {
  test("includes push and webhook columns according to boolean flag or options", () => {
    expect(notificationChannels(false)).toEqual(["email", "in_app"]);
    expect(notificationChannels(true)).toEqual(["email", "in_app", "push"]);
    expect(notificationChannels({ push: false, webhook: true })).toEqual([
      "email",
      "in_app",
      "webhook",
    ]);
    expect(notificationChannels({ push: true, webhook: true })).toEqual([
      "email",
      "in_app",
      "push",
      "webhook",
    ]);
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
          {
            topic: "document.paid",
            channel: "webhook",
            enabled: true,
            mandatory: false,
            digestMode: "instant",
          },
        ],
        timeZone: "Europe/Prague",
        quietHours: { enabled: false, start: "22:00", end: "07:00" },
      },
      channels: notificationChannels({ push: true, webhook: true }),
    });
    const joined = Option.getOrUndefined(Arr.findFirst(rows, (r) => r.topic === "member.joined"));
    expect(Arr.map(joined?.cells ?? [], (c) => [c.channel, c.enabled])).toEqual([
      ["email", true],
      ["in_app", true],
      ["push", false],
      ["webhook", true],
    ]);
    const paid = Option.getOrUndefined(Arr.findFirst(rows, (r) => r.topic === "document.paid"));
    expect(Arr.map(paid?.cells ?? [], (c) => [c.channel, c.enabled])).toEqual([
      ["email", false],
      ["in_app", false],
      ["push", false],
      ["webhook", true],
    ]);
    expect(translate("cs", joined?.cells[2]?.label ?? { key: "common.action.retry" })).toBe("Push");
    expect(translate("en", joined?.cells[3]?.label ?? { key: "common.action.retry" })).toBe(
      "Webhook",
    );
    const toggle = { rows, topic: "member.joined", channel: "push", enabled: true } as const;
    expect(preferencePatch(toggle)).toEqual(
      Option.some({ preferences: [{ topic: "member.joined", channel: "push", enabled: true }] }),
    );
    const webhookToggle = {
      rows,
      topic: "document.paid",
      channel: "webhook",
      enabled: false,
    } as const;
    expect(preferencePatch(webhookToggle)).toEqual(
      Option.some({
        preferences: [{ topic: "document.paid", channel: "webhook", enabled: false }],
      }),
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
