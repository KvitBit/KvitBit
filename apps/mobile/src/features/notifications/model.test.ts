import { describe, expect, test } from "bun:test";
import { NotificationView } from "@kvitbit/api-contract";
import {
  type AlertParams,
  ContactId,
  ExpenseId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  inboxQuery,
  initialUnreadPoll,
  mergeInboxPage,
  nextUnreadPoll,
  noticeTone,
  reconcileAcks,
  routeForItem,
  unreadQuery,
  withAcks,
  withDismissed,
} from "./model";

const decodeView = Fn.flow(Schema.decodeUnknownEffect(NotificationView), Effect.runSync);
const WS = "0193a0b0-0000-7000-8000-0000000000bb";

const view = (n: number, readAt: string | null = null) =>
  decodeView({
    id: `0193a0b0-0000-7000-8000-0000000000a${n}`,
    workspaceId: WS,
    topic: "member.joined",
    severity: "info",
    params: { topic: "member.joined", version: 1, userId: "u", role: "admin" },
    resource: null,
    readAt,
    createdAt: "2026-11-30T10:00:00Z",
  });

const WORKSPACE: WorkspaceSummary = {
  id: WorkspaceId.make(WS),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const page = (items: ReadonlyArray<NotificationView>, nextCursor: string | null = null) =>
  mergeInboxPage({
    current: { items: [], nextCursor: null },
    page: { items, nextCursor },
    append: false,
  });

describe("unread poll", () => {
  test("a 304 keeps the count and ETag; a body replaces both", () => {
    const first = nextUnreadPoll({
      previous: initialUnreadPoll,
      body: { count: 3 },
      etag: '"3~a~x"',
    });
    expect(first).toEqual({ count: 3, etag: '"3~a~x"' });
    expect(nextUnreadPoll({ previous: first, body: undefined, etag: '"3~a~x"' })).toBe(first);
    expect(nextUnreadPoll({ previous: first, body: { count: 0 }, etag: undefined })).toEqual({
      count: 0,
      etag: null,
    });
  });

  test("sends If-None-Match only once an ETag is known", () => {
    expect(unreadQuery(null)).toEqual({});
    expect(unreadQuery('"1"')).toEqual({ "if-none-match": '"1"' });
  });
});

describe("inbox", () => {
  test("query filters unread and passes the cursor", () => {
    expect(inboxQuery({ tab: "unread", cursor: null })).toEqual({
      unread: "true",
      cursor: undefined,
    });
    expect(inboxQuery({ tab: "all", cursor: "c" })).toEqual({ unread: undefined, cursor: "c" });
  });

  test("pages append and keep the latest cursor", () => {
    const one = page([view(1)], "next");
    const two = mergeInboxPage({
      current: one,
      page: { items: [view(2)], nextCursor: null },
      append: true,
    });
    expect(Arr.map(two.items, (i) => i.id)).toEqual([view(1).id, view(2).id]);
    expect(two.nextCursor).toBeNull();
  });

  test("an acknowledged row leaves the Unread tab and turns read in All", () => {
    const loaded = page([view(1), view(2)]);
    const acked = new Set([view(1).id]);
    const unread = withAcks({ tab: "unread", page: loaded, acked });
    expect(Arr.map(unread.items, (i) => i.id)).toEqual([view(2).id]);
    const all = withAcks({ tab: "all", page: loaded, acked });
    expect(Arr.map(all.items, (i) => i.unread)).toEqual([false, true]);
    expect(withAcks({ tab: "unread", page: loaded, acked: new Set() })).toBe(loaded);
  });

  test("a queued read hands off to the outbox and survives its send, but not its discard", () => {
    const id = view(1).id;
    const queued = { local: new Set([id]), handedOff: new Set([id]) };
    const waiting = new Map([[id, { sending: false }]]);
    const sending = new Map([[id, { sending: true }]]);
    // Not shown yet: the local acknowledgement still holds the row.
    expect(reconcileAcks({ acks: queued, previous: new Map(), current: new Map() }).acks).toBe(
      queued,
    );
    const shown = reconcileAcks({ acks: queued, previous: new Map(), current: waiting }).acks;
    expect([...shown.local, ...shown.handedOff]).toEqual([]);
    const sent = reconcileAcks({ acks: shown, previous: sending, current: new Map() });
    expect(sent.settled).toEqual([id]);
    expect(sent.acks.local.has(id)).toBe(true);
    const discarded = reconcileAcks({ acks: shown, previous: waiting, current: new Map() });
    expect(discarded.settled).toEqual([]);
    expect(discarded.acks.local.has(id)).toBe(false);
  });

  test("an online read that passes through the outbox is not settled twice", () => {
    const id = view(1).id;
    const acks = { local: new Set([id]), handedOff: new Set<string>() };
    const sending = new Map([[id, { sending: true }]]);
    expect(reconcileAcks({ acks, previous: sending, current: new Map() }).settled).toEqual([]);
  });

  test("a row opens in its workspace's slug, or nowhere for an unknown workspace", () => {
    const [item] = page([view(1)]).items;
    if (item === undefined) throw new Error("no item");
    expect(routeForItem({ item, workspaces: [WORKSPACE] }).pipe(Option.getOrUndefined)).toEqual({
      _tag: "Settings",
      ws: WORKSPACE.slug,
      section: "team",
    });
    expect(routeForItem({ item, workspaces: [] }).pipe(Option.isNone)).toBe(true);
  });

  test("routes Expense, Expenses, Contact and Contacts notification targets", () => {
    const expenseId = ExpenseId.make("0193a0b0-0000-7000-8000-0000000000e1");
    const contactId = ContactId.make("0193a0b0-0000-7000-8000-0000000000c1");
    const makeView = (n: number, params: AlertParams) =>
      decodeView({
        id: `0193a0b0-0000-7000-8000-0000000000b${n}`,
        workspaceId: WS,
        topic: params.topic,
        severity: "info",
        params,
        resource: null,
        readAt: null,
        createdAt: "2026-11-30T10:00:00Z",
      });
    const { items } = page([
      makeView(1, {
        topic: "expense.created",
        version: 1,
        expenseId,
        description: "Hosting",
        supplierName: null,
        amount: "500",
        currency: "CZK",
      }),
      makeView(2, {
        topic: "expense.deleted",
        version: 1,
        expenseId,
        description: "Hosting",
        amount: "500",
        currency: "CZK",
      }),
      makeView(3, {
        topic: "contact.created",
        version: 1,
        contactId,
        name: "Acme",
        ico: null,
      }),
      makeView(4, {
        topic: "contact.updated",
        version: 1,
        contactId: "not-a-uuid",
        name: "Acme",
        ico: null,
      }),
    ]);
    const routes = Arr.map(items, (item) =>
      routeForItem({ item, workspaces: [WORKSPACE] }).pipe(Option.getOrUndefined),
    );
    expect(routes).toEqual([
      { _tag: "Expense", ws: WORKSPACE.slug, id: expenseId, mode: "view" },
      { _tag: "Expenses", ws: WORKSPACE.slug, query: {} },
      { _tag: "Contact", ws: WORKSPACE.slug, id: contactId, mode: "view" },
      { _tag: "Contacts", ws: WORKSPACE.slug, query: {} },
    ]);
  });
});

describe("system notice", () => {
  test("dismissals accumulate without mutating the previous set", () => {
    const before: ReadonlySet<string> = new Set(["a"]);
    const after = withDismissed({ dismissed: before, key: "b" });
    expect([...after]).toEqual(["a", "b"]);
    expect(before.size).toBe(1);
  });

  test("critical notices render as errors", () => {
    expect(noticeTone("critical")).toBe("error");
    expect(noticeTone("warning")).toBe("warning");
    expect(noticeTone("info")).toBe("info");
  });
});
