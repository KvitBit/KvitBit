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
import { CaptureEmailSender } from "../../../src/testing/ports";
import type { Env } from "../workspaces/harness";
import { as, scenario, seed, W } from "../workspaces/harness";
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
  for (const job of jobs) if (job._tag === "Fanout") yield* steps.fanout(job.workspaceId, job.id);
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
          (d) => (d._tag === "Dispatch" ? steps.claim(d.workspaceId, d.id) : Effect.die(d)),
          { concurrency: 1 },
        );
        expect(outcomes).toContain("skipped");
        expect(outcomes).toContain("sending");
      }),
    );
  });

  test("reconcile restarts stale events and housekeeping purges after 90 days", async () => {
    await scenarioPush(
      Effect.gen(function* () {
        const s = yield* seed();
        yield* clearStarted;
        yield* TestClock.adjust("2 hours");
        const stale = yield* steps.reconcileStaleAlerts(60 * 60 * 1000);
        expect(stale.events.length).toBeGreaterThan(0);
        yield* runFanouts;
        yield* TestClock.adjust("91 days");
        const purged = yield* steps.purgeExpiredNotifications();
        expect(purged).toBeGreaterThan(0);
        const repo = yield* NotificationsRepo;
        const left = yield* repo.findStaleEvents("9999-01-01T00:00:00Z");
        expect(left).toEqual([]);
        expect(s.member.role).toBe("member");
      }),
    );
  });
});
