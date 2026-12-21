import { expect, test } from "bun:test";
import { CoreStore, NotificationsRepo, SystemNoticesRepo } from "@kvitbit/core";
import {
  AlertEventId,
  NotificationDeliveryId,
  NotificationId,
  PushDeviceId,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { PgliteTestDatabase } from "../../src/persistence";
import { CoreStoreSql } from "../../src/persistence/CoreStoreSql";
import { NotificationsRepoSql } from "../../src/persistence/repos/notifications";
import { SystemNoticesRepoSql } from "../../src/persistence/repos/systemNotices";

const Database = Layer.mergeAll(CoreStoreSql, NotificationsRepoSql, SystemNoticesRepoSql).pipe(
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
            inAppVisible: true,
            digestedAt: null,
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
        },
      ]);
    }).pipe(Effect.provide(Database)),
  );
});

const delivery = (
  n: number,
  target:
    | { readonly _tag: "Email"; readonly address: string }
    | { readonly _tag: "PushDevice"; readonly deviceId: PushDeviceId },
) => ({
  id: NotificationDeliveryId.make(id(900 + n)),
  workspaceId: ws,
  notificationId: NotificationId.make(id(1)),
  target,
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
        repo.insertDelivery(delivery(1, { _tag: "Email", address: "u@example.test" })),
      );
      const phone = yield* store.transaction(
        repo.insertDelivery(
          delivery(2, { _tag: "PushDevice", deviceId: PushDeviceId.make(id(501)) }),
        ),
      );
      const tablet = yield* store.transaction(
        repo.insertDelivery(
          delivery(3, { _tag: "PushDevice", deviceId: PushDeviceId.make(id(502)) }),
        ),
      );
      const retried = yield* store.transaction(
        repo.insertDelivery(
          delivery(4, { _tag: "PushDevice", deviceId: PushDeviceId.make(id(501)) }),
        ),
      );
      expect([email.id, phone.id, tablet.id]).toEqual([
        NotificationDeliveryId.make(id(901)),
        NotificationDeliveryId.make(id(902)),
        NotificationDeliveryId.make(id(903)),
      ]);
      expect(retried.id).toBe(phone.id);
      const all = yield* repo.deliveriesOfEvent(ws, AlertEventId.make(id(101)));
      expect(all.length).toBe(3);

      // Verify expand-phase dual-write columns and digested_at stamp without sentinel rows.
      const sql = yield* SqlClient.SqlClient;
      const rawDeliveries = yield* sql<{
        readonly id: string;
        readonly channel: string;
        readonly target_address: string;
        readonly target_email: string | null;
        readonly target_device_id: string | null;
        readonly status: string;
        readonly delivery_status: string | null;
      }>`
        SELECT id::text, channel::text, target_address, target_email,
          target_device_id::text, status::text, delivery_status::text
        FROM notification_deliveries
        ORDER BY id ASC
      `;
      expect(rawDeliveries[0]).toMatchObject({
        channel: "email",
        target_address: "u@example.test",
        target_email: "u@example.test",
        target_device_id: null,
        status: "queued",
        delivery_status: "queued",
      });
      expect(rawDeliveries[1]).toMatchObject({
        channel: "push",
        target_address: id(501),
        target_email: null,
        target_device_id: id(501),
        status: "queued",
        delivery_status: "queued",
      });

      yield* store.transaction(repo.markDigested([NotificationId.make(id(2))], at(27)));
      const emailed = yield* repo.emailedAmong([
        NotificationId.make(id(1)),
        NotificationId.make(id(2)),
        NotificationId.make(id(3)),
      ]);
      expect(Arr.sort(emailed, Order.String)).toEqual([
        NotificationId.make(id(1)),
        NotificationId.make(id(2)),
      ]);
    }).pipe(Effect.provide(Database), Effect.scoped),
  );
});

test("SQL inbox hides inAppVisible=false separately from archivedAt; SystemNoticesRepoSql dual-writes 6 locales", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { repo, store } = yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const notices = yield* SystemNoticesRepo;
      yield* store.transaction(
        Effect.andThen(
          repo.insertEvent({
            id: AlertEventId.make(id(110)),
            workspaceId: ws,
            revision: 1,
            topic: "bank_mail_feed.failed",
            severity: "warning",
            actorUserId: null,
            params: {
              topic: "bank_mail_feed.failed",
              version: 1,
              bankAccountId: id(301),
              inboundLogId: null,
              reason: "auth_rejected",
            },
            resourceType: "BankAccount",
            resourceId: id(301),
            dedupeKey: "bmf-1",
            status: "fanned_out",
            workflowAttempt: 0,
            updatedAt: at(24),
            createdAt: at(24),
          }),
          repo.insertNotification({
            id: NotificationId.make(id(10)),
            workspaceId: ws,
            revision: 1,
            alertEventId: AlertEventId.make(id(110)),
            userId: user,
            topic: "bank_mail_feed.failed",
            severity: "warning",
            params: {
              topic: "bank_mail_feed.failed",
              version: 1,
              bankAccountId: id(301),
              inboundLogId: null,
              reason: "auth_rejected",
            },
            resourceType: "BankAccount",
            resourceId: id(301),
            inAppVisible: false,
            digestedAt: null,
            readAt: null,
            archivedAt: null,
            createdAt: at(24),
          }),
        ),
      );
      const visible = yield* repo.listInbox({
        userId: user,
        workspaceIds: [ws],
        unreadOnly: false,
        limit: 10,
        after: null,
      });
      expect(Arr.map(visible, (r): string => r.id)).toEqual([id(3), id(2), id(1)]);
      const stored = yield* repo.getNotification(ws, NotificationId.make(id(10)));
      expect(stored.inAppVisible).toBe(false);
      expect(stored.archivedAt).toBeNull();

      yield* notices.insert({
        id: id(801),
        severity: "warning",
        bodies: { cs: "Údržba", en: "Maintenance", pl: "Konserwacja", sk: "Údržba SK" },
        startsAt: at(19),
        endsAt: at(29),
        dismissible: true,
        createdAt: at(19),
      });
      const active = yield* notices.listActive(at(25));
      expect(active).toHaveLength(1);
      expect(active[0]?.bodies).toEqual({
        cs: "Údržba",
        en: "Maintenance",
        pl: "Konserwacja",
        sk: "Údržba SK",
      });
      const legacyCols = yield* sql<{ readonly body_cs: string; readonly body_en: string }>`
        SELECT body_cs, body_en FROM system_notices WHERE id = ${id(801)}::uuid
      `;
      expect(legacyCols[0]).toEqual({ body_cs: "Údržba", body_en: "Maintenance" });
    }).pipe(Effect.provide(Database), Effect.scoped),
  );
});
