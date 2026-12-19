import { describe, expect, spyOn, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { NotificationView } from "@kvitbit/api-contract";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { fetchUnread, updateNotifications } from "../../src/app/notifications";
import { NotificationBell, SystemNoticeBar } from "../../src/app/notifications-view";
import { defaultPrefs } from "../../src/app/prefs";
import { Message, type Model } from "../../src/app/root";
import { init } from "../../src/main";
import type { Markup } from "../../src/ui/html";
import { queuingStore, type RecordedWrite, runCommand } from "../documents/fixtures";
import { anonymous, ctxFor, DEMO_WORKSPACE, signedIn, testLocalStore, WS } from "../support";

const decodeView = Fn.flow(Schema.decodeUnknownEffect(NotificationView), Effect.runSync);
const isNamedOperation = Schema.is(Schema.Struct({ args: Schema.Struct({ name: Schema.String }) }));

const view = (id: string, workspaceId: string, readAt: string | null = null): NotificationView =>
  decodeView({
    id,
    workspaceId,
    topic: "member.joined",
    severity: "info",
    params: { topic: "member.joined", version: 1, userId: "u", role: "admin" },
    resource: null,
    readAt,
    createdAt: "2026-11-30T10:00:00Z",
  });

const KNOWN = view("0193a0b0-0000-7000-8000-0000000000a1", DEMO_WORKSPACE.id);
const FOREIGN = view(
  "0193a0b0-0000-7000-8000-0000000000a2",
  "0193a0b0-0000-7000-8000-0000000000ff",
);

const boot = (session = signedIn): Model =>
  init({ path: `/w/${WS}`, prefs: defaultPrefs("en"), session, today: "2026-11-30" }).model;

const withInbox = (items: ReadonlyArray<NotificationView>, unread: number): Model => {
  const model = boot();
  return {
    ...model,
    notifications: {
      ...model.notifications,
      unread,
      inboxOpen: true,
      items: { _tag: "Loaded", seq: 1, data: items },
    },
  };
};

const operationNames = (commands: ReadonlyArray<unknown> | undefined) =>
  Arr.flatMap(commands ?? [], (command) => (isNamedOperation(command) ? [command.args.name] : []));

const renderHtml = async (markup: (send: Send<Message>) => Markup): Promise<string> => {
  const fixture = Html.component({
    name: "NotificationsFixture",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, markup(createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const mockFetch = (handle: (request: Request) => Response) =>
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (input: Parameters<typeof fetch>[0], options?: Parameters<typeof fetch>[1]) =>
        Promise.resolve().then(() => handle(new Request(input, options))),
      { preconnect: () => undefined },
    ),
  );

describe("shell notifications", () => {
  test("a tick polls the unread count and refetches System Notices once the last load settles, signed in only", () => {
    const first = updateNotifications(boot(), Message.TickedNotifications());
    expect(operationNames(first.commands)).toEqual([
      "Notifications.UnreadCount",
      "Notifications.SystemNotices",
    ]);
    const second = updateNotifications(first.model, Message.TickedNotifications());
    expect(operationNames(second.commands)).toEqual(["Notifications.UnreadCount"]);
    const loaded = updateNotifications(
      second.model,
      Message.GotSystemNotices({ notices: [], dismissed: [] }),
    );
    expect(
      operationNames(updateNotifications(loaded.model, Message.TickedNotifications()).commands),
    ).toEqual(["Notifications.UnreadCount", "Notifications.SystemNotices"]);
    expect(updateNotifications(boot(anonymous), Message.TickedNotifications()).commands).toBe(
      undefined,
    );
  });

  test("an unchanged poll keeps the count and a fresh one replaces count and ETag", () => {
    const counted = updateNotifications(boot(), Message.PolledUnread({ count: 4, etag: '"a"' }));
    expect(counted.model.notifications).toMatchObject({ unread: 4, etag: '"a"' });
    const same = updateNotifications(
      counted.model,
      Message.PolledUnread({ count: null, etag: '"a"' }),
    );
    expect(same.model.notifications.unread).toBe(4);
  });

  test("the poll sends If-None-Match and reads 304 as unchanged", async () => {
    const seen: Array<string | null> = [];
    const fetch = mockFetch((request) => {
      seen.push(request.headers.get("if-none-match"));
      return request.headers.get("if-none-match") === '"3~x"'
        ? new Response(null, { status: 304, headers: { etag: '"3~x"' } })
        : Response.json({ count: 3 }, { headers: { etag: '"3~x"' } });
    });
    try {
      const run = (etag: string | null) =>
        Effect.runPromise(fetchUnread(etag).pipe(Effect.provide(testLocalStore())));
      expect(await run(null)).toEqual(Message.PolledUnread({ count: 3, etag: '"3~x"' }));
      expect(await run('"3~x"')).toEqual(Message.PolledUnread({ count: null, etag: '"3~x"' }));
      expect(seen).toEqual([null, '"3~x"']);
    } finally {
      fetch.mockRestore();
    }
  });

  test("a failed poll keeps the previous ETag", async () => {
    const fetch = mockFetch(() => new Response("down", { status: 503 }));
    try {
      const reply = await Effect.runPromise(
        fetchUnread('"1~y"').pipe(Effect.provide(testLocalStore())),
      );
      expect(reply).toEqual(Message.PolledUnread({ count: null, etag: '"1~y"' }));
    } finally {
      fetch.mockRestore();
    }
  });

  test("the badge follows the server count past the loaded page, from zero to large", async () => {
    const ctx = ctxFor({ route: boot().route, locale: "en" });
    const bell = (model: Model) => renderHtml((send) => NotificationBell({ model, ctx, send }));
    const page = withInbox([KNOWN], 1);
    const large = updateNotifications(page, Message.PolledUnread({ count: 250, etag: '"250~z"' }));
    expect(large.model.notifications.unread).toBe(250);
    expect(await bell(large.model)).toContain("99+");
    const zero = updateNotifications(
      large.model,
      Message.PolledUnread({ count: 0, etag: '"0~z"' }),
    );
    expect(zero.model.notifications.unread).toBe(0);
    expect(await bell(zero.model)).not.toContain("bg-error");
    expect(await bell(zero.model)).not.toContain("99+");
    const failed = updateNotifications(
      large.model,
      Message.PolledUnread({ count: null, etag: '"250~z"' }),
    );
    expect(failed.model.notifications.unread).toBe(250);
  });

  test("mark-read and mark-all-read refresh the server count with the current ETag", () => {
    const model = withInbox([KNOWN], 40);
    const polled = updateNotifications(model, Message.PolledUnread({ count: 40, etag: '"40~q"' }));
    const after = updateNotifications(polled.model, Message.MarkedRead());
    expect(operationNames(after.commands)).toEqual(["Notifications.UnreadCount"]);
    const all = updateNotifications(polled.model, Message.ClickedMarkAllRead());
    expect(all.model.notifications.unread).toBe(0);
    const restored = updateNotifications(
      all.model,
      Message.PolledUnread({ count: 3, etag: '"3~q"' }),
    );
    expect(restored.model.notifications.unread).toBe(3);
  });

  test("a network error during the poll keeps the ETag", async () => {
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(() => Promise.reject(new TypeError("offline")), {
        preconnect: () => undefined,
      }),
    );
    try {
      const reply = await Effect.runPromise(
        fetchUnread('"2~n"').pipe(Effect.provide(testLocalStore())),
      );
      expect(reply).toEqual(Message.PolledUnread({ count: null, etag: '"2~n"' }));
    } finally {
      fetch.mockRestore();
    }
  });

  test("queued mark-read keeps the optimistic count until the next regular poll", async () => {
    const clicked = updateNotifications(
      withInbox([KNOWN, FOREIGN], 2),
      Message.ClickedNotification({ id: KNOWN.id }),
    );
    const writes: Array<RecordedWrite> = [];
    const reply = await runCommand({ commands: clicked.commands, store: queuingStore({ writes }) });
    expect(writes).toEqual([{ kind: "notifications.markRead", input: { id: KNOWN.id } }]);
    expect(reply).toEqual(Message.QueuedMarkRead());
    const queued = updateNotifications(clicked.model, Message.QueuedMarkRead());
    expect(queued.model.notifications.unread).toBe(1);
    expect(queued.commands).toBeUndefined();
    const refused = updateNotifications(clicked.model, Message.FailedMarkRead({ id: KNOWN.id }));
    expect(refused.model.notifications.unread).toBe(2);
    expect(refused.model.notifications.items).toMatchObject({
      data: [{ readAt: null }, { readAt: null }],
    });
  });

  test("clicking a row in a known workspace marks it read and opens its target", () => {
    const result = updateNotifications(
      withInbox([KNOWN, FOREIGN], 2),
      Message.ClickedNotification({ id: KNOWN.id }),
    );
    expect(result.navigate).toBe(`/w/${WS}/settings/team`);
    expect(operationNames(result.commands)).toEqual(["Notifications.MarkRead"]);
    expect(result.model.notifications.unread).toBe(1);
    expect(result.model.notifications.inboxOpen).toBe(false);
    expect(result.model.notifications.items).toMatchObject({
      data: [{ readAt: "2026-11-30" }, { readAt: null }],
    });
  });

  test("clicking notifications with Expense, Expenses, Contact, and Contacts targets navigates to the right routes", () => {
    const expenseId = "0193a0b0-0000-7000-8000-000000000101";
    const contactId = "0193a0b0-0000-7000-8000-000000000202";
    const mk = (
      id: string,
      topic: string,
      params: Readonly<Record<string, string | number | null>>,
    ): NotificationView =>
      decodeView({
        id,
        workspaceId: DEMO_WORKSPACE.id,
        topic,
        severity: "info",
        params,
        resource: null,
        readAt: null,
        createdAt: "2026-11-30T10:00:00Z",
      });
    const expenseCreated = mk("0193a0b0-0000-7000-8000-0000000000b1", "expense.created", {
      topic: "expense.created",
      version: 1,
      expenseId,
      description: "Hosting",
      amount: "120.00",
      currency: "EUR",
      supplierName: null,
    });
    const expenseDeleted = mk("0193a0b0-0000-7000-8000-0000000000b2", "expense.deleted", {
      topic: "expense.deleted",
      version: 1,
      expenseId,
      description: "Hosting",
      amount: "120.00",
      currency: "EUR",
    });
    const contactCreated = mk("0193a0b0-0000-7000-8000-0000000000b3", "contact.created", {
      topic: "contact.created",
      version: 1,
      contactId,
      name: "Acme s.r.o.",
      ico: null,
    });
    const contactInvalidId = mk("0193a0b0-0000-7000-8000-0000000000b4", "contact.updated", {
      topic: "contact.updated",
      version: 1,
      contactId: "not-a-uuid",
      name: "Acme s.r.o.",
      ico: null,
    });
    const inbox = withInbox([expenseCreated, expenseDeleted, contactCreated, contactInvalidId], 4);
    expect(
      updateNotifications(inbox, Message.ClickedNotification({ id: expenseCreated.id })).navigate,
    ).toBe(`/w/${WS}/expenses/${expenseId}`);
    expect(
      updateNotifications(inbox, Message.ClickedNotification({ id: expenseDeleted.id })).navigate,
    ).toBe(`/w/${WS}/expenses`);
    expect(
      updateNotifications(inbox, Message.ClickedNotification({ id: contactCreated.id })).navigate,
    ).toBe(`/w/${WS}/contacts/${contactId}`);
    expect(
      updateNotifications(inbox, Message.ClickedNotification({ id: contactInvalidId.id })).navigate,
    ).toBe(`/w/${WS}/contacts`);
  });

  test("clicking a row of an unknown workspace marks it read and stays", () => {
    const result = updateNotifications(
      withInbox([FOREIGN], 1),
      Message.ClickedNotification({ id: FOREIGN.id }),
    );
    expect(result.navigate).toBeUndefined();
    expect(operationNames(result.commands)).toEqual(["Notifications.MarkRead"]);
    expect(result.model.notifications).toMatchObject({ unread: 0, inboxOpen: true });
  });

  test("Mark all read clears the badge and every row; tabs reload the list", () => {
    const all = updateNotifications(withInbox([KNOWN, FOREIGN], 2), Message.ClickedMarkAllRead());
    expect(all.model.notifications.unread).toBe(0);
    expect(operationNames(all.commands)).toEqual(["Notifications.MarkAllRead"]);
    const tab = updateNotifications(all.model, Message.SelectedInboxTab({ tab: "all" }));
    expect(tab.model.notifications.tab).toBe("all");
    expect(tab.model.notifications.items._tag).toBe("Refreshing");
    expect(operationNames(tab.commands)).toEqual(["Notifications.List"]);
  });

  test("the bell caps its badge and a dismissed System Notice stays hidden", async () => {
    const notice = {
      id: "n1",
      version: "0123456789abcdef",
      dismissible: true,
      severity: "warning",
      text: { cs: "Údržba", en: "Maintenance" },
    } as const;
    const base = boot();
    const model: Model = {
      ...base,
      notifications: { ...base.notifications, unread: 120, notices: [notice] },
    };
    const ctx = ctxFor({ route: model.route, locale: "en" });
    expect(await renderHtml((send) => NotificationBell({ model, ctx, send }))).toContain("99+");
    expect(await renderHtml((send) => SystemNoticeBar({ model, ctx, send }))).toContain(
      "Maintenance",
    );
    const dismissed = updateNotifications(
      model,
      Message.DismissedSystemNotice({ key: ViewModels.systemNoticeKey(notice) }),
    );
    const hidden = await renderHtml((send) =>
      SystemNoticeBar({ model: dismissed.model, ctx, send }),
    );
    expect(hidden).not.toContain("Maintenance");
  });
});
