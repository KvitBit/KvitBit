import { describe, expect, test } from "bun:test";
import { NotificationView } from "@kvitbit/api-contract";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  afterRead,
  inboxQuery,
  initialUnreadPoll,
  mergeInboxPage,
  nextUnreadPoll,
  noticeTone,
  routeForItem,
  unreadQuery,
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

  test("a read row leaves the Unread tab and turns read in All", () => {
    const { items } = page([view(1), view(2)]);
    const id = view(1).id;
    expect(Arr.map(afterRead({ tab: "unread", items, id }), (i) => i.id)).toEqual([view(2).id]);
    expect(afterRead({ tab: "unread", items, id: "all" })).toEqual([]);
    expect(Arr.map(afterRead({ tab: "all", items, id }), (i) => i.unread)).toEqual([false, true]);
    expect(Arr.map(afterRead({ tab: "all", items, id: "all" }), (i) => i.unread)).toEqual([
      false,
      false,
    ]);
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
