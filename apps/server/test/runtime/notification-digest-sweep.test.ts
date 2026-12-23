import { expect, test } from "bun:test";
import { CoreStore, NotificationSettingsRepo, NotificationsRepo } from "@kvitbit/core";
import { ExportJobs as RuntimeExportJobs } from "@kvitbit/core/runtime";
import { CaptureEmailSender, StartedAlertJobs, StartedImportSessions } from "@kvitbit/core/testing";
import {
  AlertEventId,
  Caller,
  NotificationDeliveryId,
  NotificationId,
  UserId,
  type WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as MessageStorage from "effect/cluster/MessageStorage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { makeCronHandlers, notificationDigestSweep } from "../../src/runtime/crons";
import { AttachmentInventory } from "../../src/wiring/attachmentInventory";
import { runSqlCore } from "../persistence/conformance/sqlCore";

// runSqlCore's clock: 2026-11-23T09:00:00Z, a Monday, 10:00 in Prague (daily slot 07:00Z).
const id = (n: number) => `01950000-0000-7000-8000-${Str.padStart(12, "0")(String(n))}`;
const person = (n: number) => ({
  userId: UserId.make(id(n)),
  name: `User ${n}`,
  email: `u${n}@example.test`,
});
const alice = person(1);
const bob = person(2);

const createWorkspace = (owner: typeof alice) =>
  Effect.flatMap(Workspaces, (w) =>
    w.create(Caller.account({ ...owner, channel: "web", locale: "cs" }), { name: owner.name }),
  );

/** One `member.joined` inbox row for `userId`, with its fanned-out event. */
const seedNotification = (n: number, workspaceId: WorkspaceId, userId: UserId, at: string) =>
  Effect.gen(function* () {
    const repo = yield* NotificationsRepo;
    yield* (yield* CoreStore).transaction(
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
          updatedAt: at,
          createdAt: at,
        }),
        repo.insertNotification({
          id: NotificationId.make(id(200 + n)),
          workspaceId,
          revision: 1,
          alertEventId: AlertEventId.make(id(100 + n)),
          userId,
          topic: "member.joined",
          severity: "info",
          params: { topic: "member.joined" },
          resourceType: null,
          resourceId: null,
          inAppVisible: true,
          digestedAt: null,
          readAt: null,
          archivedAt: null,
          createdAt: at,
        }),
      ),
    );
    return NotificationId.make(id(200 + n));
  });

const deferred = (
  n: number,
  workspaceId: WorkspaceId,
  notificationId: NotificationId,
  deliverAfter: string,
) => ({
  id: NotificationDeliveryId.make(id(900 + n)),
  workspaceId,
  revision: 1,
  notificationId,
  target: { _tag: "Email" as const, address: `t${n}@example.test` },
  status: "deferred" as const,
  workflowAttempt: 0,
  idempotencyKey: `delivery-${n}`,
  attempts: 0,
  lastError: null,
  deliverAfter,
  sentAt: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
});

test("digest sweep releases due deferred rows; OutboxReconcile never sees deferred ones", async () => {
  const exit = await runSqlCore({
    effect: Effect.gen(function* () {
      const { workspaceId } = yield* createWorkspace(alice);
      const notificationId = yield* seedNotification(
        1,
        workspaceId,
        alice.userId,
        "2026-11-23T06:00:00.000Z",
      );
      const repo = yield* NotificationsRepo;
      const store = yield* CoreStore;
      const due = deferred(1, workspaceId, notificationId, "2026-11-23T08:00:00.000Z");
      const later = deferred(2, workspaceId, notificationId, "2026-11-23T20:00:00.000Z");
      yield* store.transaction(
        Effect.andThen(repo.insertDelivery(due), repo.insertDelivery(later)),
      );

      // Old updated_at, yet deferred rows are not stale outbox work.
      const stale = yield* repo.findStaleDeliveries("2026-11-23T09:00:00.000Z");
      expect(stale).toEqual([]);

      yield* notificationDigestSweep;
      const released = yield* repo.getDelivery(workspaceId, due.id);
      const waiting = yield* repo.getDelivery(workspaceId, later.id);
      const startedRef = yield* StartedAlertJobs;
      const started = yield* Ref.get(startedRef);
      return {
        released: released.status,
        waiting: waiting.status,
        waitingAfter: waiting.deliverAfter,
        started,
      };
    }),
    options: { users: [alice] },
  });
  expect(exit).toMatchObject({
    _tag: "Success",
    value: {
      released: "queued",
      waiting: "deferred",
      waitingAfter: "2026-11-23T20:00:00.000Z",
      started: [{ _tag: "Dispatch", id: id(901) }],
    },
  });
}, 30_000);

test("claimDigest is a compare-and-set on the stored stamp", async () => {
  const exit = await runSqlCore({
    effect: Effect.gen(function* () {
      const settings = yield* NotificationSettingsRepo;
      const at = "2026-11-23T09:00:00.000Z";
      const first = yield* settings.claimDigest(alice.userId, "daily", null, at);
      const again = yield* settings.claimDigest(alice.userId, "daily", null, at);
      const next = yield* settings.claimDigest(
        alice.userId,
        "daily",
        at,
        "2026-11-24T09:00:00.000Z",
      );
      const weekly = yield* settings.claimDigest(alice.userId, "weekly", null, at);
      const [row] = yield* settings.settingsOf([alice.userId]);
      return { first, again, next, weekly, row };
    }),
    options: { users: [alice] },
  });
  expect(exit).toMatchObject({
    _tag: "Success",
    value: {
      first: true,
      again: false,
      next: true,
      weekly: true,
      row: {
        timeZone: "Europe/Prague",
        quietHours: { enabled: false, start: "22:00", end: "07:00" },
        lastDailyDigestAt: "2026-11-24T09:00:00.000Z",
        lastWeeklyDigestAt: "2026-11-23T09:00:00.000Z",
      },
    },
  });
}, 30_000);

test("digest sweep sends one email per due user and none on a rerun", async () => {
  const exit = await runSqlCore({
    effect: Effect.gen(function* () {
      const repo = yield* NotificationsRepo;
      const capture = yield* CaptureEmailSender;
      let n = 0;
      for (const user of [alice, bob]) {
        const { workspaceId } = yield* createWorkspace(user);
        n += 1;
        yield* seedNotification(n, workspaceId, user.userId, "2026-11-23T06:00:00.000Z");
        n += 1;
        yield* seedNotification(n, workspaceId, user.userId, "2026-11-23T06:30:00.000Z");
        yield* repo.setPreference({
          userId: user.userId,
          topic: "member.joined",
          channel: "email",
          enabled: true,
          digestMode: "daily",
        });
      }
      yield* notificationDigestSweep;
      const first = yield* Ref.get(capture.sent);
      yield* notificationDigestSweep;
      return {
        recipients: Arr.map(first, (m) => m.message.to),
        attempts: yield* Ref.get(capture.attempts),
      };
    }),
    options: { users: [alice, bob] },
  });
  expect(exit).toMatchObject({
    _tag: "Success",
    value: { recipients: [[alice.email], [bob.email]], attempts: 2 },
  });
}, 30_000);

const housekeepingPorts = Layer.mergeAll(
  Layer.succeed(RuntimeExportJobs, {
    purgeExpired: Effect.succeed(0),
    reportingTables: () => Effect.die("Unexpected reporting table lookup"),
    finish: () => Effect.die("Unexpected export completion"),
    fail: () => Effect.die("Unexpected export failure"),
  }),
  MessageStorage.layerNoop,
  Layer.succeed(AttachmentInventory, { olderThan: () => Stream.empty }),
);

test("housekeeping's daily pass releases stranded deferrals and sends due digests", async () => {
  const exit = await runSqlCore({
    effect: Effect.gen(function* () {
      const { workspaceId } = yield* createWorkspace(alice);
      const repo = yield* NotificationsRepo;
      const store = yield* CoreStore;
      // A deferral whose release wake was lost, due at 08:00Z.
      const releaseFor = yield* seedNotification(
        1,
        workspaceId,
        alice.userId,
        "2026-11-23T06:00:00.000Z",
      );
      const stranded = deferred(1, workspaceId, releaseFor, "2026-11-23T08:00:00.000Z");
      yield* store.transaction(repo.insertDelivery(stranded));
      // A daily digest whose 07:00Z wake was lost.
      yield* seedNotification(2, workspaceId, alice.userId, "2026-11-23T06:30:00.000Z");
      yield* repo.setPreference({
        userId: alice.userId,
        topic: "member.joined",
        channel: "email",
        enabled: true,
        digestMode: "daily",
      });
      yield* makeCronHandlers().housekeeping.pipe(Effect.provide(housekeepingPorts));
      const released = yield* repo.getDelivery(workspaceId, stranded.id);
      const capture = yield* CaptureEmailSender;
      const sent = yield* Ref.get(capture.sent);
      return {
        released: released.status,
        recipients: Arr.map(sent, (m) => m.message.to),
        started: yield* Effect.flatMap(StartedAlertJobs, Ref.get),
      };
    }),
    options: { users: [alice] },
  });
  expect(exit).toMatchObject({
    _tag: "Success",
    value: {
      released: "queued",
      recipients: [[alice.email]],
      started: [{ _tag: "Dispatch", id: id(901) }],
    },
  });
}, 30_000);

test("housekeeping purges expired auth_ceremonies rows while keeping active ones", async () => {
  const exit = await runSqlCore({
    effect: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO auth_ceremonies (id, kind, payload, expires_at)
        VALUES
          ('expired-consent', 'oauth_consent', '', '2026-11-23T08:59:59.000Z'::timestamptz),
          ('active-consent', 'oauth_consent', '', '2026-11-23T09:05:00.000Z'::timestamptz)
      `;
      yield* makeCronHandlers().housekeeping.pipe(Effect.provide(housekeepingPorts));
      const rows = yield* sql<{ readonly id: string }>`
        SELECT id FROM auth_ceremonies ORDER BY id
      `;
      return Arr.map(rows, (row) => row.id);
    }),
    options: { users: [alice] },
  });
  expect(exit).toMatchObject({ _tag: "Success", value: ["active-consent"] });
}, 30_000);

test("housekeeping expires an import session and starts the lost worker of another", async () => {
  const exit = await runSqlCore({
    effect: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { workspaceId } = yield* createWorkspace(alice);
      const session = (key: string, state: string, activeDays: number) =>
        sql`insert into import_sessions
          (id,workspace_id,user_id,request_key,input_digest,provider,channel,locale,include,grants,state,active_at)
          values (${key},${workspaceId},${alice.userId},${key},'d','other','web','cs',
          '{"contacts":true,"documents":true,"payments":true,"expenses":true}'::jsonb,
          '["import.run"]'::jsonb,${state},now()-${`${activeDays} days`}::interval)`;
      const waiting = "01950000-0000-7000-8000-0000000000e1";
      const silent = "01950000-0000-7000-8000-0000000000e2";
      yield* session(waiting, "review", 31);
      yield* session(silent, "running", 1);
      yield* makeCronHandlers().housekeeping.pipe(Effect.provide(housekeepingPorts));
      const states = yield* sql`select id,state from import_sessions order by id`;
      const started = yield* Effect.flatMap(StartedImportSessions, Ref.get);
      expect(states).toEqual([
        { id: waiting, state: "expired" },
        { id: silent, state: "running" },
      ]);
      expect(started).toMatchObject([{ workspaceId, sessionId: silent }]);
    }),
    options: { users: [alice] },
  });
  expect(exit).toMatchObject({ _tag: "Success" });
}, 30_000);
