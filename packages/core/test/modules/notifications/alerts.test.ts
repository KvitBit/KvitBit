import { describe, expect, test } from "bun:test";
import { type AccessEvent, NotFound } from "@kvitbit/domain/contract";
import {
  EmailNotAccepted,
  EmailOutcomeUnknown,
  EmailRejected,
  EmailSender,
} from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Order from "effect/Order";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { AlertJobs } from "../../../src/modules/notifications";
import { PushDevicesRepo } from "../../../src/modules/notifications/devices-repo";
import {
  NotificationsRepo,
  NotificationsRepoMemory,
} from "../../../src/modules/notifications/repo";
import * as steps from "../../../src/modules/notifications/steps";
import { UserDirectory } from "../../../src/modules/workspaces/ports";
import { WorkspacesRepo } from "../../../src/modules/workspaces/repo";
import { alertJob } from "../../../src/runtime";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { StartedAlertJobs } from "../../../src/testing";
import { CaptureEmailSender } from "../../../src/testing/ports";
import { MemoryTables } from "../../helpers";
import type { Env } from "../workspaces/harness";
import { ADMIN, as, failure, OWNER, scenario, seed, W } from "../workspaces/harness";
import { type PushServices, withPush } from "./push-fakes";

const scenarioPush = <A, E>(effect: Effect.Effect<A, E, Env | PushServices>) =>
  scenario(effect.pipe(withPush()));

const apiKey: AccessEvent = {
  action: "apiKey.create",
  subject: { entity: "ApiKey", id: "key-1", name: "CI key" },
};

const started = Effect.flatMap(StartedAlertJobs, Ref.get);
const clearStarted = Effect.flatMap(StartedAlertJobs, (ref) => Ref.set(ref, []));
const fanouts = Effect.map(started, (jobs) => EffectArray.filter(jobs, (j) => j._tag === "Fanout"));

/** Fan-out of every started event, then the dispatch starts it queued. */
const runFanouts = Effect.gen(function* () {
  const jobs = yield* started;
  yield* clearStarted;
  for (const job of jobs)
    if (job._tag === "Fanout") yield* alertJob.fanout(job.workspaceId, job.id);
  const after = yield* started;
  return EffectArray.filter(after, (j) => j._tag === "Dispatch");
});

describe("Member Alerts", () => {
  test("api key creation alerts owner and admin once, and the email goes out", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seed();
        yield* runFanouts; // member.joined from seeding
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey));
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey));
        const emitted = yield* fanouts;
        expect(emitted).toHaveLength(1);
        const dispatches = yield* runFanouts;
        expect(dispatches).toHaveLength(2);
        const outcomes = yield* Effect.forEach(
          dispatches,
          (d) => (d._tag === "Dispatch" ? steps.deliver(d.workspaceId, d.id) : Effect.die(d)),
          { concurrency: 1 },
        );
        expect(outcomes).toEqual(["sent", "sent"]);
        const sent = yield* Effect.flatMap(CaptureEmailSender, (c) => Ref.get(c.sent));
        const to = EffectArray.flatMap(sent, (m) => m.message.to);
        expect(EffectArray.sort(to, Order.String)).toEqual([
          "admin@example.cz",
          "owner@example.cz",
        ]);
      }),
    );
  });

  test("a member who left before dispatch is skipped (J3)", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seed();
        const dispatches = yield* runFanouts; // member.joined: owner and admin
        yield* as(s.admin)(ws.leave(s.admin));
        const outcomes = yield* Effect.forEach(
          dispatches,
          (d) => (d._tag === "Dispatch" ? alertJob.claim(d.workspaceId, d.id) : Effect.die(d)),
          { concurrency: 1 },
        );
        expect(outcomes).toContain("skipped");
        expect(outcomes).toContain("sending");
      }),
    );
  });

  test("dispatch and exhausted retries stay terminal on replay", () =>
    scenarioPush(
      Effect.gen(function* () {
        yield* seed();
        const [success, exhausted] = yield* runFanouts;
        if (success === undefined || exhausted === undefined)
          return yield* Effect.die("expected two deliveries");
        const { workspaceId, id } = success;
        const claimed = yield* alertJob.claim(workspaceId, id);
        expect(claimed).toBe("sending");
        const dispatched = yield* alertJob.dispatch(workspaceId, id);
        expect(dispatched).toBe("sent");
        const lateGiveUp = yield* alertJob.giveUp(workspaceId, id);
        expect(lateGiveUp).toBe("sent");
        const replayed = yield* alertJob.dispatch(workspaceId, id);
        expect(replayed).toBe("sent");

        const secondClaim = yield* alertJob.claim(workspaceId, exhausted.id);
        expect(secondClaim).toBe("sending");
        const failed = yield* alertJob.giveUp(workspaceId, exhausted.id, "provider_timeout");
        expect(failed).toBe("failed");
        const repeatedFailure = yield* alertJob.giveUp(workspaceId, exhausted.id);
        expect(repeatedFailure).toBe("failed");
        const afterFailure = yield* alertJob.dispatch(workspaceId, exhausted.id);
        expect(afterFailure).toBe("failed");
        const repo = yield* NotificationsRepo;
        const stored = yield* repo.getDelivery(workspaceId, exhausted.id);
        expect(stored).toMatchObject({
          status: "failed",
          lastError: "provider_timeout",
        });
        const capture = yield* CaptureEmailSender;
        const messages = yield* Ref.get(capture.sent);
        expect(messages).toHaveLength(1);
      }),
    ));

  test("reconciliation and purge surface store outages", () =>
    scenarioPush(
      Effect.gen(function* () {
        const repo = yield* NotificationsRepo;
        const outage = StoreUnavailable.make({});
        const down = () => Effect.fail(outage);
        const offline = Effect.provideService(NotificationsRepo, {
          ...repo,
          findStaleEvents: down,
          purgeBefore: down,
        });
        const reconcileError = yield* failure(alertJob.reconcileStale(1000).pipe(offline));
        expect(reconcileError).toEqual(outage);
        const purgeError = yield* failure(alertJob.purgeExpired().pipe(offline));
        expect(purgeError).toEqual(outage);
      }),
    ));

  test("reconcile restarts stale events and housekeeping purges after 90 days", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        yield* seed();
        const events = yield* fanouts;
        yield* clearStarted;
        const fresh = yield* alertJob.reconcileStale(60 * 60 * 1000);
        expect(fresh).toEqual({
          events: [],
          deliveries: [],
        });
        yield* TestClock.adjust("2 hours");
        const stale = yield* alertJob.reconcileStale(60 * 60 * 1000);
        expect(stale.events).toEqual(
          EffectArray.map(events, ({ workspaceId, id }) => ({ workspaceId, id })),
        );
        expect(stale.events.length).toBeGreaterThan(0);
        yield* runFanouts;
        const earlyPurge = yield* alertJob.purgeExpired();
        expect(earlyPurge).toBe(0);
        yield* TestClock.adjust("91 days");
        const purged = yield* alertJob.purgeExpired();
        expect(purged).toBeGreaterThan(0);
        const repo = yield* NotificationsRepo;
        const left = yield* repo.findStaleEvents("9999-01-01T00:00:00Z");
        expect(left).toEqual([]);
        const repeatedPurge = yield* alertJob.purgeExpired();
        expect(repeatedPurge).toBe(0);
      }),
    );
  });
});

const down = () => Effect.fail(StoreUnavailable.make({}));

const pendingEvent = Effect.gen(function* () {
  const { admin } = yield* seed();
  yield* clearStarted;
  const ws = yield* W;
  yield* as(admin)(ws.recordAccessEvent(admin, apiKey));
  const [job] = yield* fanouts;
  if (job === undefined) return yield* Effect.die("expected API key alert");
  yield* clearStarted;
  return job;
});

test("failed deduplication and list queries cannot masquerade as existing or missing alerts", () =>
  scenarioPush(
    Effect.gen(function* () {
      const { workspaceId, id } = yield* pendingEvent;
      const store = yield* CoreStore;
      const repo = yield* NotificationsRepo;
      const event = yield* store.transaction(repo.lockEvent(workspaceId, id));
      yield* steps.fanout(workspaceId, id);
      const [delivery] = yield* repo.deliveriesOfEvent(workspaceId, id);
      if (delivery === undefined) return yield* Effect.die("expected email delivery");
      const row = yield* repo.getNotification(workspaceId, delivery.notificationId);
      const tables = yield* MemoryTables;
      const offline = Layer.succeed(MemoryTables, {
        collection: (def) => ({
          ...tables.collection(def),
          findUnique: down,
          list: down,
          listGlobal: down,
        }),
      });
      const failing = yield* NotificationsRepo.pipe(
        Effect.provide(NotificationsRepoMemory.pipe(Layer.provide(offline), Layer.fresh)),
      );
      const errors = [
        yield* failure(store.transaction(failing.insertEvent(event))),
        yield* failure(store.transaction(failing.insertNotification(row))),
        yield* failure(store.transaction(failing.insertDelivery(delivery))),
        yield* failure(failing.listSince(row.userId, [workspaceId], row.createdAt)),
        yield* failure(failing.emailedAmong([row.id])),
        yield* failure(failing.deliveriesOfEvent(workspaceId, id)),
        yield* failure(store.transaction(failing.purgeBefore(row.createdAt))),
      ];
      for (const error of errors) expect(error).toEqual(StoreUnavailable.make({}));
    }),
  ));

for (const operation of ["listMembers", "preferences", "activeOfUser", "insertDelivery"] as const) {
  test(`an outage in ${operation} leaves fan-out pending and safe to retry`, () =>
    scenarioPush(
      Effect.gen(function* () {
        const { workspaceId, id } = yield* pendingEvent;
        const store = yield* CoreStore;
        const repo = yield* NotificationsRepo;
        const workspaces = yield* WorkspacesRepo;
        const devices = yield* PushDevicesRepo;
        const error = yield* steps
          .fanout(workspaceId, id)
          .pipe(
            Effect.provideService(
              WorkspacesRepo,
              operation === "listMembers" ? { ...workspaces, listMembers: down } : workspaces,
            ),
            Effect.provideService(
              PushDevicesRepo,
              operation === "activeOfUser" ? { ...devices, activeOfUser: down } : devices,
            ),
            Effect.provideService(
              NotificationsRepo,
              operation === "preferences" || operation === "insertDelivery"
                ? { ...repo, [operation]: down }
                : repo,
            ),
            Effect.flip,
          );
        expect(error).toEqual(StoreUnavailable.make({}));
        const event = yield* store.transaction(repo.lockEvent(workspaceId, id));
        expect(event.status).toBe("pending");
        for (const user of [ADMIN, OWNER]) {
          const rows = yield* repo.listSince(user, [workspaceId], "1970-01-01T00:00:00.000Z");
          expect(rows).toEqual([]);
        }
        const deliveries = yield* repo.deliveriesOfEvent(workspaceId, id);
        const jobs = yield* started;
        expect(deliveries).toEqual([]);
        expect(jobs).toEqual([]);
        const retry = yield* steps.fanout(workspaceId, id);
        expect(retry).toBe("fanned_out");
        const queued = yield* repo.deliveriesOfEvent(workspaceId, id);
        expect(queued).toHaveLength(2);
      }),
    ));
}

test("reconciliation warns on a failed fan-out start and continues with later events", () =>
  scenarioPush(
    Effect.gen(function* () {
      yield* seed();
      const [first, ...rest] = yield* fanouts;
      if (first === undefined || rest.length === 0)
        return yield* Effect.die("expected multiple events");
      yield* clearStarted;
      yield* TestClock.adjust("2 hours");
      const jobs = yield* AlertJobs;
      const levels: Array<string> = [];
      const logger = Logger.make((options) => {
        levels.push(options.logLevel);
      });
      yield* steps.reconcileStaleAlerts(1000).pipe(
        Effect.provideService(AlertJobs, {
          ...jobs,
          startFanout: (ws, id) =>
            id === first.id ? Effect.die("start failed") : jobs.startFanout(ws, id),
        }),
        Effect.provide(Logger.layer([logger])),
      );
      const retried = yield* fanouts;
      expect(retried).toEqual(rest);
      expect(levels).toEqual(["Warn"]);
    }),
  ));

const queuedEmail = Effect.gen(function* () {
  const { workspaceId, id } = yield* pendingEvent;
  yield* steps.fanout(workspaceId, id);
  const repo = yield* NotificationsRepo;
  const [delivery] = yield* repo.deliveriesOfEvent(workspaceId, id);
  if (delivery === undefined) return yield* Effect.die("expected queued email");
  return delivery;
});

test("rejected email stays failed on replay and records the provider rejection", () =>
  scenarioPush(
    Effect.gen(function* () {
      const { workspaceId, id } = yield* queuedEmail;
      const result = yield* steps
        .deliver(workspaceId, id)
        .pipe(
          Effect.provideService(EmailSender, { send: () => Effect.fail(EmailRejected.make({})) }),
        );
      expect(result).toBe("failed");
      const replay = yield* steps.deliver(workspaceId, id);
      expect(replay).toBe("failed");
      const repo = yield* NotificationsRepo;
      const row = yield* repo.getDelivery(workspaceId, id);
      expect(row).toMatchObject({
        status: "failed",
        attempts: 1,
        lastError: "rejected",
        sentAt: null,
      });
    }),
  ));

for (const [error, cause] of [
  [EmailNotAccepted.make({}), "not_accepted"],
  [EmailOutcomeUnknown.make({}), "outcome_unknown"],
] as const) {
  test(`email retry preserves ${cause} and reuses the delivery key`, () =>
    scenarioPush(
      Effect.gen(function* () {
        const { workspaceId, id, idempotencyKey } = yield* queuedEmail;
        const failed = yield* steps.deliver(workspaceId, id).pipe(
          Effect.provideService(EmailSender, {
            send: (_, options) => {
              expect(options.idempotencyKey).toBe(idempotencyKey);
              return Effect.fail(error);
            },
          }),
          Effect.flip,
        );
        expect(failed).toEqual(steps.NotificationRetry.make({ deliveryId: id, cause }));
        const repo = yield* NotificationsRepo;
        const pending = yield* repo.getDelivery(workspaceId, id);
        expect(pending).toMatchObject({
          status: "sending",
          attempts: 1,
          lastError: cause,
          sentAt: null,
        });
        const result = yield* steps.dispatch(workspaceId, id);
        expect(result).toBe("sent");
        const sent = yield* repo.getDelivery(workspaceId, id);
        expect(sent).toMatchObject({ attempts: 2, lastError: null, idempotencyKey });
        const capture = yield* CaptureEmailSender;
        const messages = yield* Ref.get(capture.sent);
        expect(messages).toMatchObject([{ idempotencyKey }]);
      }),
    ));
}

test("dispatch uses the recipient's preferred language", () =>
  scenarioPush(
    Effect.gen(function* () {
      const { workspaceId, id } = yield* queuedEmail;
      const directory = yield* UserDirectory;
      yield* steps.deliver(workspaceId, id).pipe(
        Effect.provideService(UserDirectory, {
          lookup: (ids) =>
            Effect.map(directory.lookup(ids), (users) =>
              EffectArray.map(users, (user) => ({ ...user, locale: "en" as const })),
            ),
        }),
      );
      const capture = yield* CaptureEmailSender;
      const messages = yield* Ref.get(capture.sent);
      expect(messages).toMatchObject([{ message: { tags: { language: "en" } } }]);
    }),
  ));

test("exhausted retries propagate lock failures and leave the delivery sending", () =>
  scenarioPush(
    Effect.gen(function* () {
      const { workspaceId, id } = yield* queuedEmail;
      yield* steps.claim(workspaceId, id);
      const repo = yield* NotificationsRepo;
      for (const error of [NotFound.make({ entity: "Workspace", id }), StoreUnavailable.make({})]) {
        const failed = yield* steps.giveUp(workspaceId, id).pipe(
          Effect.provideService(NotificationsRepo, {
            ...repo,
            lockDelivery: () => Effect.fail(error),
          }),
          Effect.flip,
        );
        expect(failed).toEqual(error);
      }
      const row = yield* repo.getDelivery(workspaceId, id);
      expect(row.status).toBe("sending");
    }),
  ));
