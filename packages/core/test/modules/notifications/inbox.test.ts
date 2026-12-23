import { expect, test } from "bun:test";
import {
  AlertEventId,
  Invalid,
  NotFound,
  NotificationId,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { Inbox, InboxLive } from "../../../src/modules/notifications";
import type { NotificationRecord } from "../../../src/modules/notifications/record";
import {
  NotificationsRepo,
  NotificationsRepoMemory,
} from "../../../src/modules/notifications/repo";
import { WorkspacesRepo } from "../../../src/modules/workspaces/repo";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { MemoryTables, WORKSPACE_B } from "../../helpers";
import { scenario, seed } from "../workspaces/harness";

const page = { limit: 100, cursor: null, unreadOnly: false };
const at = "2026-12-01T10:00:00.000Z";
const populated = Effect.gen(function* () {
  const { workspaceId, admin, member } = yield* seed();
  const repo = yield* NotificationsRepo;
  const store = yield* CoreStore;
  const row = (n: number): NotificationRecord => ({
    id: NotificationId.make(`01900000-0000-7000-8000-00000000000${n}`),
    alertEventId: AlertEventId.make(`01900000-0000-7000-8000-00000000001${n}`),
    workspaceId,
    userId: admin.userId,
    revision: 1,
    topic: "member.joined",
    severity: "info",
    resourceId: null,
    resourceType: null,
    params: {},
    inAppVisible: true,
    digestedAt: null,
    archivedAt: null,
    readAt: null,
    createdAt: at,
  });
  const older = { ...row(3), createdAt: "2026-11-30T10:00:00.000Z" };
  const lower = row(1);
  const higher = row(2);
  const other = { ...row(4), userId: member.userId };
  const hidden = { ...row(5), workspaceId: WORKSPACE_B };
  yield* store.transaction(
    Effect.forEach([lower, older, higher, other, hidden], repo.insertNotification, {
      concurrency: 1,
      discard: true,
    }),
  );
  yield* TestClock.setTime(Date.parse(at));
  return { admin, member, workspaceId, older, lower, higher, other, hidden, repo };
});

test("inbox paging breaks timestamp ties by descending id and stops at the last visible row", () =>
  scenario(
    Effect.gen(function* () {
      const { admin, higher, lower, older } = yield* populated;
      const inbox = yield* Inbox.pipe(Effect.provide(InboxLive));
      const first = yield* inbox.list(admin, { ...page, limit: 1 });
      expect(first).toEqual({ items: [higher], nextCursor: `${at}~${higher.id}` });
      const last = yield* inbox.list(admin, { ...page, limit: 2, cursor: first.nextCursor });
      expect(last).toEqual({ items: [lower, older], nextCursor: null });
    }),
  ));

test("invalid inbox limits and malformed cursor parts fail before paging", () =>
  scenario(
    Effect.gen(function* () {
      const { admin, higher } = yield* populated;
      const inbox = yield* Inbox.pipe(Effect.provide(InboxLive));
      const malformed = (field: string) =>
        Invalid.make({ issues: [{ path: [field], code: "request.malformed" }] });
      for (const limit of [0, 1.5, 101]) {
        const error = yield* Effect.flip(inbox.list(admin, { ...page, limit }));
        expect(error).toEqual(malformed("limit"));
      }
      for (const cursor of ["", `bad~${higher.id}`, `${at}~bad`, `${at}~${higher.id}~extra`]) {
        const error = yield* Effect.flip(inbox.list(admin, { ...page, cursor }));
        expect(error).toEqual(malformed("cursor"));
      }
    }),
  ));

test("read receipts are idempotent and bulk reads only affect the caller's visible unread rows", () =>
  scenario(
    Effect.gen(function* () {
      const { admin, member, workspaceId, higher, lower, older, hidden, other, repo } =
        yield* populated;
      const inbox = yield* Inbox.pipe(Effect.provide(InboxLive));
      const before = yield* inbox.unreadCount(admin);
      expect(before).toEqual({ count: 3, tag: `3~${at}~${workspaceId}` });
      for (const { id } of [other, hidden]) {
        const error = yield* Effect.flip(inbox.markRead(admin, id));
        expect(error).toEqual(NotFound.make({ entity: "Notification", id }));
      }
      yield* inbox.markRead(admin, higher.id);
      yield* TestClock.adjust("1 minute");
      yield* inbox.markRead(admin, higher.id);
      const read = yield* repo.getNotification(workspaceId, higher.id);
      expect(read.readAt).toBe(at);
      const unread = yield* inbox.list(admin, { ...page, unreadOnly: true });
      expect(unread.items).toEqual([lower, older]);
      const marked = yield* inbox.markAllRead(admin);
      const again = yield* inbox.markAllRead(admin);
      expect([marked, again]).toEqual([2, 0]);
      const after = yield* inbox.unreadCount(admin);
      expect(after).toEqual({ count: 0, tag: `0~~${workspaceId}` });
      const theirs = yield* inbox.list(member, { ...page, unreadOnly: true });
      expect(theirs.items).toEqual([other]);
      const untouched = yield* repo.getNotification(hidden.workspaceId, hidden.id);
      expect(untouched).toEqual(hidden);
    }),
  ));

const down = () => Effect.fail(StoreUnavailable.make({}));
const offlineRepo = Effect.gen(function* () {
  const tables = yield* MemoryTables;
  const offline = Layer.succeed(MemoryTables, {
    collection: (def) => ({ ...tables.collection(def), listGlobal: down }),
  });
  return yield* NotificationsRepo.pipe(
    Effect.provide(NotificationsRepoMemory.pipe(Layer.provide(offline), Layer.fresh)),
  );
});

for (const source of ["membership", "notification"] as const) {
  test(`a ${source} outage fails inbox reads and writes without changing receipts`, () =>
    scenario(
      Effect.gen(function* () {
        const { admin, higher, repo, workspaceId } = yield* populated;
        const workspaces = yield* WorkspacesRepo;
        const notifications = source === "notification" ? yield* offlineRepo : repo;
        const inbox = yield* Inbox.pipe(
          Effect.provide(InboxLive.pipe(Layer.fresh)),
          Effect.provideService(NotificationsRepo, notifications),
          Effect.provideService(
            WorkspacesRepo,
            source === "membership" ? { ...workspaces, listMembershipsOfUser: down } : workspaces,
          ),
        );
        const errors = [
          yield* Effect.flip(inbox.list(admin, page)),
          yield* Effect.flip(inbox.unreadCount(admin)),
          yield* Effect.flip(inbox.markRead(admin, higher.id)),
          yield* Effect.flip(inbox.markAllRead(admin)),
        ];
        for (const error of errors)
          expect(error).toEqual(Unavailable.make({ dependency: "database" }));
        const rows = yield* repo.unreadSummary(admin.userId, [workspaceId]);
        expect(rows.count).toBe(3);
      }),
    ));
}

test("inAppVisible=false and archivedAt are independent hide filters in memory inbox", () =>
  scenario(
    Effect.gen(function* () {
      const { admin, workspaceId, repo } = yield* populated;
      const store = yield* CoreStore;
      const hiddenInApp: NotificationRecord = {
        id: NotificationId.make("01900000-0000-7000-8000-000000000091"),
        alertEventId: AlertEventId.make("01900000-0000-7000-8000-000000000191"),
        workspaceId,
        userId: admin.userId,
        revision: 1,
        topic: "member.joined",
        severity: "info",
        resourceId: null,
        resourceType: null,
        params: {},
        inAppVisible: false,
        digestedAt: null,
        archivedAt: null,
        readAt: null,
        createdAt: "2026-12-02T10:00:00.000Z",
      };
      const archived: NotificationRecord = {
        ...hiddenInApp,
        id: NotificationId.make("01900000-0000-7000-8000-000000000092"),
        alertEventId: AlertEventId.make("01900000-0000-7000-8000-000000000192"),
        inAppVisible: true,
        archivedAt: "2026-12-02T11:00:00.000Z",
      };
      yield* store.transaction(
        Effect.andThen(repo.insertNotification(hiddenInApp), repo.insertNotification(archived)),
      );
      const inbox = yield* Inbox.pipe(Effect.provide(InboxLive));
      const listed = yield* inbox.list(admin, page);
      const ids = EffectArray.map(listed.items, (r) => r.id);
      expect(ids).not.toContain(hiddenInApp.id);
      expect(ids).not.toContain(archived.id);
      expect(listed.items).toHaveLength(3);
      const unread = yield* inbox.unreadCount(admin);
      expect(unread.count).toBe(3);
      const hiddenErr = yield* Effect.flip(inbox.markRead(admin, hiddenInApp.id));
      expect(hiddenErr).toEqual(NotFound.make({ entity: "Notification", id: hiddenInApp.id }));
      const archivedErr = yield* Effect.flip(inbox.markRead(admin, archived.id));
      expect(archivedErr).toEqual(NotFound.make({ entity: "Notification", id: archived.id }));
    }),
  ));

test("optional workspaceId strictly isolates list, unreadCount, markRead and markAllRead to one Workspace", () =>
  scenario(
    Effect.gen(function* () {
      const { admin, workspaceId, higher, lower, older, hidden, repo } = yield* populated;
      const store = yield* CoreStore;
      const workspaces = yield* WorkspacesRepo;
      // Add admin as a live member of WORKSPACE_B too so both Workspaces are visible without filter.
      yield* store.transaction(
        workspaces.insertMembership({
          id: NotificationId.make("01900000-0000-7000-8000-000000000099"),
          workspaceId: WORKSPACE_B,
          revision: 1,
          userId: admin.userId,
          role: "member",
          joinedAt: at,
          removedAt: null,
        }),
      );
      const inbox = yield* Inbox.pipe(Effect.provide(InboxLive));
      const all = yield* inbox.list(admin, page);
      expect(all.items).toHaveLength(4);
      const onlyA = yield* inbox.list(admin, { ...page, workspaceId });
      expect(onlyA.items).toEqual([higher, lower, older]);
      const onlyB = yield* inbox.list(admin, { ...page, workspaceId: WORKSPACE_B });
      expect(onlyB.items).toEqual([hidden]);
      const unreadB = yield* inbox.unreadCount(admin, WORKSPACE_B);
      expect(unreadB.count).toBe(1);
      // Cross-workspace markRead returns NotFound even though admin is a live member of both.
      const cross = yield* Effect.flip(inbox.markRead(admin, hidden.id, workspaceId));
      expect(cross).toEqual(NotFound.make({ entity: "Notification", id: hidden.id }));
      // markAllRead scoped to workspaceId leaves WORKSPACE_B untouched.
      const markedA = yield* inbox.markAllRead(admin, workspaceId);
      expect(markedA).toBe(3);
      const afterA = yield* inbox.unreadCount(admin, workspaceId);
      expect(afterA.count).toBe(0);
      const afterB = yield* inbox.unreadCount(admin, WORKSPACE_B);
      expect(afterB.count).toBe(1);
      const untouchedB = yield* repo.getNotification(WORKSPACE_B, hidden.id);
      expect(untouchedB.readAt).toBeNull();
    }),
  ));
