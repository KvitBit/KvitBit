import { describe, expect, test } from "bun:test";
import type { AccessEvent } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { StartedAlertJobs } from "../../../src/modules/notifications";
import { NotificationsRepo } from "../../../src/modules/notifications/repo";
import * as steps from "../../../src/modules/notifications/steps";
import { alertJob } from "../../../src/runtime";
import { StoreUnavailable } from "../../../src/store/CoreStore";
import { CaptureEmailSender } from "../../../src/testing/ports";
import type { Env } from "../workspaces/harness";
import { as, failure, scenario, seed, W } from "../workspaces/harness";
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
