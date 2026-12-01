import { expect, test } from "bun:test";
import { CoreStore, NotificationsRepo } from "@kvitbit/core";
import {
  AlertEventId,
  NotificationDeliveryId,
  NotificationId,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { PgliteTestDatabase } from "../../src/persistence";
import { CoreStoreSql } from "../../src/persistence/CoreStoreSql";
import { NotificationsRepoSql } from "../../src/persistence/repos/notifications";

const Database = Layer.mergeAll(CoreStoreSql, NotificationsRepoSql).pipe(
  Layer.provideMerge(PgliteTestDatabase),
);

const ws = WorkspaceId.make("01950000-0000-7000-8000-000000000001");
const other = WorkspaceId.make("01950000-0000-7000-8000-000000000002");
const user = UserId.make("01950000-0000-7000-8000-0000000000aa");
const id = (n: number) => `01950000-0000-7000-8000-${Str.padStart(12, "0")(String(n))}`;
const at = (day: number) => `2026-11-${Str.padStart(2, "0")(String(day))}T10:00:00.000Z`;

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* CoreStore;
  const repo = yield* NotificationsRepo;
  yield* sql`INSERT INTO workspaces (id, slug, name) VALUES (${ws}, 'fixture-a', 'A'), (${other}, 'fixture-b', 'B')`;
  yield* sql`INSERT INTO auth."user" (id, name, email) VALUES (${user}, 'U', 'u@example.test')`;
  const rows = [
    [1, ws, 20],
    [2, ws, 21],
    [3, ws, 22],
    [4, other, 23],
  ] as const;
  yield* store.transaction(
    Effect.forEach(
      rows,
      ([n, workspaceId, day]) =>
        Effect.andThen(
          repo.insertEvent({
            id: AlertEventId.make(id(100 + n)),
            workspaceId,
            revision: 1,
            topic: "member.joined",
            severity: "info",
            actorUserId: null,
            params: { topic: "member.joined" },
            resourceType: null,
            resourceId: null,
            dedupeKey: `k${n}`,
            status: "fanned_out",
            workflowAttempt: 0,
            updatedAt: at(day),
            createdAt: at(day),
          }),
          repo.insertNotification({
            id: NotificationId.make(id(n)),
            workspaceId,
            revision: 1,
            alertEventId: AlertEventId.make(id(100 + n)),
            userId: user,
            topic: "member.joined",
            severity: "info",
            params: { topic: "member.joined" },
            resourceType: null,
            resourceId: null,
            readAt: null,
            archivedAt: null,
            createdAt: at(day),
          }),
        ),
      { discard: true, concurrency: 1 },
    ),
  );
  return { repo, store };
});

test("SQL inbox: keyset paging, workspace filter, unread summary, markRead, preferences", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { repo, store } = yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const base = { userId: user, workspaceIds: [ws], unreadOnly: false, limit: 2 } as const;
      const page1 = yield* repo.listInbox({ ...base, after: null });
      expect(Arr.map(page1, (r): string => r.id)).toEqual([id(3), id(2)]);
      const last = page1[1];
      expect(last).toBeDefined();
      const page2 = yield* repo.listInbox({
        ...base,
        after: [last?.createdAt ?? "", last?.id ?? ""],
      });
      expect(Arr.map(page2, (r): string => r.id)).toEqual([id(1)]);

      const r1 = yield* repo.unreadSummary(user, [ws]);
      expect(r1).toEqual({ count: 3, newest: at(22) });
      const r2 = yield* repo.unreadSummary(user, []);
      expect(r2).toEqual({ count: 0, newest: null });

      const one = yield* store.transaction(
        repo.markRead({
          userId: user,
          workspaceIds: [ws],
          id: NotificationId.make(id(3)),
          at: at(25),
        }),
      );
      expect(one).toBe(1);
      const unread = yield* repo.listInbox({ ...base, unreadOnly: true, limit: 10, after: null });
      expect(Arr.map(unread, (r): string => r.id)).toEqual([id(2), id(1)]);
      const own = yield* repo.findOwnNotification(user, NotificationId.make(id(3)));
      expect(Option.map(own, (r) => r.readAt)).toEqual(Option.some(at(25)));

      const rest = yield* store.transaction(
        repo.markRead({ userId: user, workspaceIds: [ws], id: null, at: at(26) }),
      );
      expect(rest).toBe(2);
      // The other Workspace's row is untouched.
      const r3 = yield* repo.unreadSummary(user, [other]);
      expect(r3).toEqual({ count: 1, newest: at(23) });

      yield* repo.setPreference({
        userId: user,
        topic: "member.joined",
        channel: "email",
        enabled: false,
        digestMode: "daily",
      });
      const r4 = yield* repo.preferencesOfUser(user);
      expect(r4).toEqual([
        {
          userId: user,
          topic: "member.joined",
          channel: "email",
          enabled: false,
          digestMode: "daily",
          modeSince: expect.any(String),
        },
      ]);
      // updated_at moves only when the digest mode changes (it is the digest window start).
      const pref = { userId: user, topic: "member.joined", channel: "email" } as const;
      yield* repo.setPreference({ ...pref, enabled: true, digestMode: "daily" });
      const same = yield* repo.preferencesOfUser(user);
      expect(same[0]?.modeSince).toBe(r4[0]?.modeSince);
      yield* sql`UPDATE notification_preferences SET updated_at = '2026-01-01T00:00:00Z'`;
      yield* repo.setPreference({ ...pref, enabled: true, digestMode: "weekly" });
      const changed = yield* repo.preferencesOfUser(user);
      expect(changed[0]?.modeSince).not.toBe("2026-01-01T00:00:00.000Z");
    }).pipe(Effect.provide(Database)),
  );
});

const delivery = (n: number, channel: "email" | "push", targetAddress: string) => ({
  id: NotificationDeliveryId.make(id(900 + n)),
  workspaceId: ws,
  notificationId: NotificationId.make(id(1)),
  channel,
  targetAddress,
  status: "queued" as const,
  revision: 1,
  workflowAttempt: 0,
  idempotencyKey: `delivery-${n}`,
  attempts: 0,
  lastError: null,
  deliverAfter: null,
  sentAt: null,
  updatedAt: at(20),
  createdAt: at(20),
});

// ADR-0010: deliveries are unique per (notification, channel, target), one push row per device.
test("SQL deliveries: email plus one push row per device; a retried insert returns the stored row", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { repo, store } = yield* seed;
      const email = yield* store.transaction(
        repo.insertDelivery(delivery(1, "email", "u@example.test")),
      );
      const phone = yield* store.transaction(repo.insertDelivery(delivery(2, "push", id(501))));
      const tablet = yield* store.transaction(repo.insertDelivery(delivery(3, "push", id(502))));
      const retried = yield* store.transaction(repo.insertDelivery(delivery(4, "push", id(501))));
      expect([email.id, phone.id, tablet.id]).toEqual([
        NotificationDeliveryId.make(id(901)),
        NotificationDeliveryId.make(id(902)),
        NotificationDeliveryId.make(id(903)),
      ]);
      expect(retried.id).toBe(phone.id);
      const all = yield* repo.deliveriesOfEvent(ws, AlertEventId.make(id(101)));
      expect(all.length).toBe(3);
    }).pipe(Effect.provide(Database), Effect.scoped),
  );
});
