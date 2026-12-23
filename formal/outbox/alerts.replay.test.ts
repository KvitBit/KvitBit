/**
 * Replays AlertFanout.tla on the real Member Alerts code (WorkspacesTestLayer on the in-memory
 * store, AlertJobsMemory recording starts, CaptureEmailSender): the shortest path through each
 * model action, each mutant's counterexample shape, and each crash point. The test names give
 * the model actions they replay. Skill: .agents/skills/verify-outbox-recurring.
 *
 * The host transaction is `Workspaces.recordAccessEvent` (apiKey.create emits
 * workspace.api_key_created, targeting owner and admin) or `Alerts.emit` inside
 * `CoreStore.transaction`. A workflow execution is played by calling the step it runs for each
 * recorded start; a crash is a recorded start that is dropped, or a step that is not run.
 * ReconcileEvent and ReconcileDelivery are the real `reconcileStaleAlerts` past its threshold.
 * Quiet hours (ADR-0011) come from NotificationSettingsRepoMemory; Release is the real
 * `releaseDeferred`, as the fan-out's release wake (`NotificationTimers.release`, passing the
 * window end) or housekeeping's daily pass (no argument).
 */

import { describe, expect, test } from "bun:test";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Order from "effect/Order";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { Alerts } from "../../packages/core/src/modules/notifications";
import { PushDevicesRepo } from "../../packages/core/src/modules/notifications/devices-repo";
import { NotificationsRepo } from "../../packages/core/src/modules/notifications/repo";
import { NotificationSettingsRepo } from "../../packages/core/src/modules/notifications/settings-repo";
import * as steps from "../../packages/core/src/modules/notifications/steps";
import { UserDirectoryFake } from "../../packages/core/src/modules/workspaces/ports";
import { CoreStore } from "../../packages/core/src/store/CoreStore";
import {
  CaptureEmailSender,
  StartedAlertJobs,
  StartedNotificationTimers,
} from "../../packages/core/src/testing/index";
import {
  CapturePush,
  type PushServices,
  registerDevice,
  withPush,
} from "../../packages/core/test/modules/notifications/push-fakes";
import type { Env } from "../../packages/core/test/modules/workspaces/harness";
import {
  ADMIN,
  accountOf,
  as,
  OWNER,
  scenario,
  seed,
  W,
} from "../../packages/core/test/modules/workspaces/harness";
import {
  type AccessEvent,
  type AlertEventId,
  PushDeviceId,
  type WorkspaceId,
} from "../../packages/domain/src/contract";

const scenarioPush = <A, E>(effect: Effect.Effect<A, E, Env | PushServices>) =>
  scenario(effect.pipe(withPush()));

const emailOf = (userId: typeof OWNER) => accountOf(userId).email;
const HOUR = 60 * 60 * 1000;
const apiKey = (id: string): AccessEvent => ({
  action: "apiKey.create",
  subject: { entity: "ApiKey", id, name: "CI key" },
});

const started = Effect.flatMap(StartedAlertJobs, Ref.get);
/** The recorded starts, cleared: the executions the next steps play. */
const takeStarted = Effect.flatMap(StartedAlertJobs, (ref) => Ref.getAndSet(ref, []));
const sent = Effect.flatMap(CaptureEmailSender, (c) => Ref.get(c.sent));
const attempts = Effect.flatMap(CaptureEmailSender, (c) => Ref.get(c.attempts));
const sentTo = Effect.map(sent, (all) => EffectArray.flatMap(all, (m) => m.message.to));

const fanoutIds = (jobs: ReadonlyArray<{ readonly _tag: string; readonly id: string }>) =>
  EffectArray.filter(jobs, (j) => j._tag === "Fanout");

/** Plays every started execution to its end (fan-outs, then deliveries), repeatedly. */
const drain = Effect.gen(function* () {
  for (let jobs = yield* takeStarted; jobs.length > 0; jobs = yield* takeStarted) {
    for (const job of jobs) {
      if (job._tag === "Fanout") yield* steps.fanout(job.workspaceId, job.id);
      else yield* steps.deliver(job.workspaceId, job.id);
    }
  }
});

/** Claim (only) of every started dispatch, then a crash: returns the claimed statuses. */
const claimStarted = Effect.gen(function* () {
  const jobs = yield* takeStarted;
  return yield* Effect.forEach(
    jobs,
    (d) => (d._tag === "Dispatch" ? steps.claim(d.workspaceId, d.id) : Effect.die(d)),
    { concurrency: 1 },
  );
});

/** Seeded Acme with its member.joined alerts fanned out and sent, and the capture cleared. */
const seeded = Effect.gen(function* () {
  const s = yield* seed();
  yield* drain;
  const capture = yield* CaptureEmailSender;
  yield* Ref.set(capture.sent, []);
  yield* Ref.set(capture.attempts, 0);
  return s;
});

/** Inbox rows of the event by user id, read through its delivery rows (one per inbox row). */
const rowsOf = (workspaceId: WorkspaceId, id: AlertEventId) =>
  Effect.gen(function* () {
    const repo = yield* NotificationsRepo;
    const store = yield* CoreStore;
    const rows = yield* store.transaction(repo.deliveriesOfEvent(workspaceId, id));
    const users = yield* Effect.forEach(
      rows,
      (r) =>
        Effect.map(repo.getNotification(workspaceId, r.notificationId), (n) => String(n.userId)),
      { concurrency: 1 },
    );
    return { rows, users: EffectArray.sort(users, Order.String) };
  });

/** The one fan-out the host transaction started. */
const onlyFanout = Effect.gen(function* () {
  const jobs = yield* started;
  if (fanoutIds(jobs).length !== 1) return yield* Effect.die("expected exactly one fan-out start");
  const job = jobs[0];
  if (job === undefined || job._tag !== "Fanout") return yield* Effect.die("no fan-out start");
  return job;
});

const DEVICE = PushDeviceId.make("0190a000-0000-7000-8000-0000000000d1");
const ADMINS = EffectArray.sort([String(OWNER), String(ADMIN)], Order.String);

describe("AlertFanout replay", () => {
  test("HostEmit, HostCommit, HostHook, FanoutRun, FanoutHook, Claim, Send(ok), Record", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k1")));
        const job = yield* onlyFanout;
        yield* drain;
        const { rows, users } = yield* rowsOf(job.workspaceId, job.id);
        expect(users).toEqual(ADMINS);
        expect(EffectArray.map(rows, (r) => r.status)).toEqual(["sent", "sent"]);
        const to = yield* sentTo;
        expect(EffectArray.sort(to, Order.String)).toEqual(
          EffectArray.sort([emailOf(OWNER), emailOf(ADMIN)], Order.String),
        );
      }),
    );
  });

  test("StartedOnlyCommitted: HostEmit then HostRollback writes no event and starts nothing", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const s = yield* seeded;
        const store = yield* CoreStore;
        const alerts = yield* Alerts;
        const exit = yield* store
          .transaction(
            Effect.andThen(
              alerts.emit({
                workspaceId: s.workspaceId,
                params: {
                  topic: "workspace.api_key_created",
                  version: 1,
                  apiKeyId: "k2",
                  name: "CI key",
                },
                actorUserId: null,
                resource: null,
                dedupeKey: "rollback:k2",
              }),
              Effect.fail("host aborted" as const),
            ),
          )
          .pipe(Effect.exit);
        expect(Exit.isFailure(exit)).toBe(true);
        const jobs = yield* started;
        expect(jobs).toEqual([]);
        yield* TestClock.adjust("2 hours");
        const stale = yield* steps.reconcileStaleAlerts(HOUR);
        expect(stale.events).toEqual([]);
      }),
    );
  });

  test("OneEventPerDedupeKey: a second HostEmit of the same key writes and starts nothing", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k3")));
        yield* as(s.owner)(ws.recordAccessEvent(s.owner, apiKey("k3")));
        const jobs = yield* started;
        expect(fanoutIds(jobs)).toHaveLength(1);
      }),
    );
  });

  test("OneInboxRowPerUserDedupe: DupFanout after fan-out adds no row and restarts queued sends", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k4")));
        const job = yield* onlyFanout;
        yield* takeStarted;
        const firstRun = yield* steps.fanout(job.workspaceId, job.id);
        expect(firstRun).toBe("fanned_out");
        const first = yield* takeStarted; // FanoutHook: the dispatch starts, then a crash
        expect(first).toHaveLength(2);
        const rerun = yield* steps.fanout(job.workspaceId, job.id);
        expect(rerun).toBe("fanned_out");
        const again = yield* started;
        expect(again).toEqual(first);
        const inbox = yield* rowsOf(job.workspaceId, job.id);
        expect(inbox.users).toEqual(ADMINS);
        yield* drain;
        const to = yield* sentTo;
        expect(to).toHaveLength(2);
      }),
    );
  });

  test("NoLostAlert: HostCrash before HostHook, recovered by ReconcileEvent", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k5")));
        const job = yield* onlyFanout;
        yield* takeStarted; // the start is lost with the host process
        yield* TestClock.adjust("2 hours");
        const stale = yield* steps.reconcileStaleAlerts(HOUR);
        expect(stale.events).toEqual([{ workspaceId: job.workspaceId, id: job.id }]);
        yield* drain;
        const to = yield* sentTo;
        expect(to).toHaveLength(2);
      }),
    );
  });

  test("NoLostAlert: FanoutCrash after commit, before FanoutHook, recovered by ReconcileDelivery", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k6")));
        const job = yield* onlyFanout;
        yield* takeStarted;
        yield* steps.fanout(job.workspaceId, job.id);
        yield* takeStarted; // the dispatch starts are lost with the fan-out process
        yield* TestClock.adjust("2 hours");
        const stale = yield* steps.reconcileStaleAlerts(HOUR);
        expect(stale.events).toEqual([]);
        expect(stale.deliveries).toHaveLength(2);
        yield* drain;
        const { rows } = yield* rowsOf(job.workspaceId, job.id);
        expect(EffectArray.map(rows, (r) => r.status)).toEqual(["sent", "sent"]);
      }),
    );
  });

  test("NoLostAlert: DispatchCrash after Claim (sending), recovered by ReconcileDelivery", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k7")));
        const job = yield* onlyFanout;
        yield* takeStarted;
        yield* steps.fanout(job.workspaceId, job.id);
        const claimed = yield* claimStarted;
        expect(claimed).toEqual(["sending", "sending"]);
        yield* TestClock.adjust("2 hours");
        const stale = yield* steps.reconcileStaleAlerts(HOUR);
        expect(stale.deliveries).toHaveLength(2);
        yield* drain;
        const to = yield* sentTo;
        expect(to).toHaveLength(2);
      }),
    );
  });

  test("NoDeliveryToIneligible: Churn(removal) after fan-out, Claim skips", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k8")));
        yield* drainFanoutOnly;
        yield* as(s.owner)(ws.setRole(s.owner, ADMIN, null));
        yield* drain;
        const to = yield* sentTo;
        expect(to).toEqual([emailOf(OWNER)]);
      }),
    );
  });

  test("NoDeliveryToIneligible: Churn(role the topic does not target) after fan-out, Claim skips", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k9")));
        yield* drainFanoutOnly;
        yield* as(s.owner)(ws.setRole(s.owner, ADMIN, "member"));
        yield* drain;
        const to = yield* sentTo;
        expect(to).toEqual([emailOf(OWNER)]);
      }),
    );
  });

  test("NoDeliveryToIneligible: Churn(user deleted) after fan-out, Claim skips", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k10")));
        yield* drainFanoutOnly;
        yield* deleteUser(ADMIN);
        yield* drain;
        const to = yield* sentTo;
        expect(to).toEqual([emailOf(OWNER)]);
      }),
    );
  });

  test("NoDeliveryToIneligible: Claim(sending), DispatchCrash, Churn, ReconcileDelivery re-checks the sending row", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k11")));
        const job = yield* onlyFanout;
        yield* takeStarted;
        yield* steps.fanout(job.workspaceId, job.id);
        yield* claimStarted;
        yield* as(s.owner)(ws.setRole(s.owner, ADMIN, null));
        yield* TestClock.adjust("2 hours");
        yield* steps.reconcileStaleAlerts(HOUR);
        yield* drain;
        const to = yield* sentTo;
        expect(to).toEqual([emailOf(OWNER)]);
        const { rows } = yield* rowsOf(job.workspaceId, job.id);
        expect(
          EffectArray.sort(
            EffectArray.map(rows, (r) => r.status),
            Order.String,
          ),
        ).toEqual(["sent", "skipped"]);
      }),
    );
  });

  test("Send(not_accepted), Record retries, Send(ok); Send(rejected) fails; retries exhausted, GiveUp", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k12")));
        const job = yield* onlyFanout;
        yield* takeStarted;
        yield* steps.fanout(job.workspaceId, job.id);
        const jobs = yield* takeStarted;
        const [a, b] = EffectArray.filter(
          jobs,
          (j): j is Extract<typeof j, { _tag: "Dispatch" }> => j._tag === "Dispatch",
        );
        if (a === undefined || b === undefined) return yield* Effect.die("two dispatches");
        yield* CaptureEmailSender.failNext("not_accepted", "rejected", "outcome_unknown");
        const retry = yield* steps.deliver(a.workspaceId, a.id).pipe(Effect.flip);
        expect(retry._tag).toBe("NotificationRetry");
        const delivered = yield* steps.deliver(b.workspaceId, b.id);
        expect(delivered).toBe("failed"); // rejected
        const unknown = yield* steps.dispatch(a.workspaceId, a.id).pipe(Effect.flip);
        expect(unknown.cause).toBe("outcome_unknown");
        const gaveUp = yield* steps.giveUp(a.workspaceId, a.id);
        expect(gaveUp).toBe("failed");
        const afterGiveUp = yield* steps.dispatch(a.workspaceId, a.id);
        expect(afterGiveUp).toBe("failed"); // no send after GiveUp
        const calls = yield* attempts;
        expect(calls).toBe(3);
        const accepted = yield* sent;
        expect(accepted).toEqual([]);
      }),
    );
  });

  test("Push NoDeliveryToIneligible: FanoutRun, Churn(device revoked), Claim skips the push", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* registerDevice({ userId: s.admin.userId, id: DEVICE, token: "tok" });
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k1")));
        const job = yield* onlyFanout;
        yield* takeStarted;
        yield* steps.fanout(job.workspaceId, job.id);
        const devices = yield* PushDevicesRepo;
        yield* devices.revoke(DEVICE, "2026-11-23T09:30:00.000Z");
        const statuses = yield* claimStarted;
        const { rows } = yield* rowsOf(job.workspaceId, job.id);
        const push = EffectArray.filter(rows, (r) => r.target._tag === "PushDevice");
        expect(EffectArray.map(push, (r) => [r.status, r.lastError])).toEqual([
          ["skipped", "device_revoked"],
        ]);
        expect(statuses).toContain("skipped");
        const pushed = yield* CapturePush.sent;
        expect(pushed).toEqual([]);
      }),
    );
  });

  test("NoCallToDeadToken: Claim, Send(token_invalid), Record revokes; DupDispatch, ReconcileDelivery call nothing", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seeded;
        yield* registerDevice({ userId: s.admin.userId, id: DEVICE, token: "tok" });
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey("k1")));
        const job = yield* onlyFanout;
        yield* takeStarted;
        yield* steps.fanout(job.workspaceId, job.id);
        yield* CapturePush.failNext("invalid");
        yield* drain;
        const { rows } = yield* rowsOf(job.workspaceId, job.id);
        const push = EffectArray.filter(rows, (r) => r.target._tag === "PushDevice");
        const row = push[0];
        if (row === undefined) return yield* Effect.die("no push row");
        expect([row.status, row.lastError]).toEqual(["failed", "token_invalid"]);
        const again = yield* steps.deliver(row.workspaceId, row.id);
        expect(again).toBe("failed");
        yield* TestClock.adjust("2 hours");
        const stale = yield* steps.reconcileStaleAlerts(HOUR);
        expect(stale.deliveries).toEqual([]);
        const devices = yield* PushDevicesRepo;
        const active = yield* devices.activeOfUser(s.admin.userId);
        expect(active).toEqual([]);
        const pushed = yield* CapturePush.sent;
        expect(pushed).toEqual([]);
      }),
    );
  });

  /** Owner and admin quiet 09:00-12:00 Prague: TEST_NOW (10:00 Prague) is inside, ends 11:00Z. */
  const quietAdmins = Effect.gen(function* () {
    const settings = yield* NotificationSettingsRepo;
    const quietHours = { enabled: true, start: "09:00", end: "12:00" };
    yield* settings.saveTiming(OWNER, { quietHours });
    yield* settings.saveTiming(ADMIN, { quietHours });
  });
  const WINDOW_END = "2026-11-23T11:00:00.000Z";

  /** A quiet api-key alert after HostEmit, HostCommit, HostHook, FanoutRun and FanoutHook. */
  const quietFanout = (key: string) =>
    Effect.gen(function* () {
      const ws = yield* W;
      const s = yield* seeded;
      yield* quietAdmins;
      yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey(key)));
      const job = yield* onlyFanout;
      yield* drain;
      return job;
    });

  test("FanoutRun(quiet), FanoutHook, DupDispatch, Claim(deferred untouched), ReconcileDelivery skips deferred, Release(wake), ReleaseHook, Claim, Send(ok), Record", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const job = yield* quietFanout("q1");
        const before = yield* rowsOf(job.workspaceId, job.id);
        expect(before.users).toEqual(ADMINS);
        expect(EffectArray.map(before.rows, (r) => r.status)).toEqual(["deferred", "deferred"]);
        expect(EffectArray.map(before.rows, (r) => r.deliverAfter)).toEqual([
          WINDOW_END,
          WINDOW_END,
        ]);
        // FanoutHook starts only queued rows; the deferred rows share one release wake.
        const v1 = yield* started;
        expect(v1).toEqual([]);
        const timers = yield* Effect.flatMap(StartedNotificationTimers, Ref.get);
        expect(timers).toEqual([{ _tag: "Release", deliverAfter: WINDOW_END }]);
        // DeferredNotSentEarly: a stray dispatch (DupDispatch) leaves the row deferred.
        for (const row of before.rows) {
          const v2 = yield* steps.deliver(row.workspaceId, row.id);
          expect(v2).toBe("deferred");
        }
        const v3 = yield* attempts;
        expect(v3).toBe(0);
        // OutboxReconcile reads queued and sending rows only.
        yield* TestClock.adjust("30 minutes");
        const stale = yield* steps.reconcileStaleAlerts(0);
        expect(stale.deliveries).toEqual([]);
        // Not due yet: release moves nothing.
        const v4 = yield* steps.releaseDeferred();
        expect(v4).toEqual([]);
        // The release wake fires on a clock a minute behind: its own instant still counts.
        yield* TestClock.adjust("89 minutes");
        const v5 = yield* steps.releaseDeferred(WINDOW_END);
        expect(v5).toHaveLength(2);
        const jobs = yield* started;
        expect(EffectArray.map(jobs, (j) => j._tag)).toEqual(["Dispatch", "Dispatch"]);
        // Housekeeping's daily release pass finds nothing left to move.
        const v6 = yield* steps.releaseDeferred();
        expect(v6).toEqual([]);
        yield* drain;
        const after = yield* rowsOf(job.workspaceId, job.id);
        expect(EffectArray.map(after.rows, (r) => r.status)).toEqual(["sent", "sent"]);
        const recipients = yield* sentTo;
        expect(EffectArray.sort(recipients, Order.String)).toEqual(
          EffectArray.sort([emailOf(OWNER), emailOf(ADMIN)], Order.String),
        );
      }),
    );
  });

  test("DeferredDelivered: Release, ReleaseCrash (start lost), ReconcileDelivery, Claim, Send(ok), Record", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const job = yield* quietFanout("q2");
        yield* TestClock.adjust("2 hours");
        const v7 = yield* steps.releaseDeferred();
        expect(v7).toHaveLength(2);
        // The release dies after commit: its afterCommit starts never run.
        yield* takeStarted;
        const queued = yield* rowsOf(job.workspaceId, job.id);
        expect(EffectArray.map(queued.rows, (r) => r.status)).toEqual(["queued", "queued"]);
        yield* TestClock.adjust("2 hours");
        expect((yield* steps.reconcileStaleAlerts(HOUR)).deliveries).toHaveLength(2);
        yield* drain;
        const after = yield* rowsOf(job.workspaceId, job.id);
        expect(EffectArray.map(after.rows, (r) => r.status)).toEqual(["sent", "sent"]);
      }),
    );
  });
});

/** Runs the started fan-outs only; their dispatch starts stay recorded for `drain`. */
const drainFanoutOnly = Effect.gen(function* () {
  const job = yield* onlyFanout;
  yield* takeStarted;
  yield* steps.fanout(job.workspaceId, job.id);
});

const deleteUser = (userId: typeof ADMIN) =>
  Effect.flatMap(UserDirectoryFake, (fake) =>
    Ref.update(fake.users, (all) => {
      const next = new Map(all);
      next.delete(userId);
      return next;
    }),
  );
