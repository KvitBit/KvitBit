/**
 * Exact-time wakes end to end: the core on PGlite starts wakes after commit through the live
 * starters, an in-memory WorkflowEngine runs the handlers, and TestClock moves time to the
 * durable sleeps' instants. No sweep runs in these tests.
 */
import { expect, test } from "bun:test";
import {
  AddressBooks,
  AddressBooksRepo,
  Alerts,
  CoreStore,
  Inbox,
  NotificationsRepo,
  RemoteUnavailable,
} from "@kvitbit/core";
import { AddressBookProbe, alertSteps } from "@kvitbit/core/runtime";
import { CaptureEmailSender, StartedAlertJobs } from "@kvitbit/core/testing";
import { Caller, UserId, type WorkspaceId, Workspaces } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import type * as Workflow from "effect/workflow/Workflow";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import {
  AddressBookProbeWorkflow,
  addressBookProbeLayer,
  DigestWakeWorkflow,
  digestWakeLayer,
  NotificationReleaseWorkflow,
  notificationReleaseLayer,
} from "../../src/runtime/workflows";
import { AddressBookProbeJobsLive, NotificationTimersLive } from "../../src/wiring/workflows";
import { SqlTestCore } from "../persistence/conformance/sqlCore";
import { DisabledPushPortsForTests, DisabledWebhookPortsForTests } from "./disabledPorts";

const alice = {
  userId: UserId.make("01950000-0000-7000-8000-000000000001"),
  name: "Alice",
  email: "alice@example.test",
};

const engine = WorkflowEngine.layerMemory;
const wakes = Layer.mergeAll(AddressBookProbeJobsLive, NotificationTimersLive).pipe(
  Layer.provide(engine),
);
const testLayer = () =>
  Layer.mergeAll(addressBookProbeLayer, notificationReleaseLayer, digestWakeLayer).pipe(
    Layer.provideMerge(engine),
    Layer.provideMerge(DisabledPushPortsForTests),
    Layer.provideMerge(DisabledWebhookPortsForTests),
    Layer.provideMerge(SqlTestCore({ users: [alice], wakes })),
    Layer.provideMerge(TestClock.layer()),
  );
type Services = Layer.Success<ReturnType<typeof testLayer>>;

const run = <A, E>(start: string, effect: Effect.Effect<A, E, Services>) =>
  TestClock.setTime(Date.parse(start)).pipe(
    Effect.andThen(effect),
    Effect.provide(testLayer()),
    Effect.runPromise,
  );

/** One workflow execution: how to find it and poll it. */
interface Execution<A, E> {
  readonly label: string;
  readonly executionId: Effect.Effect<string>;
  readonly poll: (
    executionId: string,
  ) => Effect.Effect<Option.Option<Workflow.Result<A, E>>, never, WorkflowEngine.WorkflowEngine>;
}

const probeRun = (
  payload: Parameters<typeof AddressBookProbeWorkflow.executionId>[0],
): Execution<"applied" | "stale", never> => ({
  label: "probe",
  executionId: AddressBookProbeWorkflow.executionId(payload),
  poll: AddressBookProbeWorkflow.poll,
});

const releaseRun = (
  payload: Parameters<typeof NotificationReleaseWorkflow.executionId>[0],
): Execution<number, never> => ({
  label: "release",
  executionId: NotificationReleaseWorkflow.executionId(payload),
  poll: NotificationReleaseWorkflow.poll,
});

const digestRun = (
  payload: Parameters<typeof DigestWakeWorkflow.executionId>[0],
): Execution<"sent" | "skipped" | "stale", never> => ({
  label: "digest",
  executionId: DigestWakeWorkflow.executionId(payload),
  poll: DigestWakeWorkflow.poll,
});

/** Polls the execution until `done` accepts its result. */
const awaitResult = <A, E>(
  execution: Execution<A, E>,
  done: (result: Workflow.Result<A, E>) => boolean,
) =>
  Effect.gen(function* () {
    const executionId = yield* execution.executionId;
    for (let wait = 0; wait < 200; wait++) {
      const result = yield* execution.poll(executionId);
      if (Option.isSome(result) && done(result.value)) return result.value;
      yield* Effect.promise(() => Bun.sleep(10));
    }
    return yield* Effect.die(new Error(`${execution.label} did not reach the expected state`));
  });

const suspended = <A, E>(execution: Execution<A, E>) =>
  awaitResult(execution, (r) => r._tag === "Suspended");

const completed = <A, E>(execution: Execution<A, E>) =>
  Effect.flatMap(
    awaitResult(execution, (r) => r._tag === "Complete"),
    (result) =>
      result._tag === "Complete" && Exit.isSuccess(result.exit)
        ? Effect.succeed(result.exit.value)
        : Effect.die(new Error(`${execution.label} did not succeed`)),
  );

const createWorkspace = Effect.flatMap(Workspaces, (w) =>
  w.create(Caller.account({ ...alice, channel: "web", locale: "cs" }), { name: "Wakes" }),
);

const outage = RemoteUnavailable.make({ reason: "server", detail: "503" });

const healthOf = (workspaceId: WorkspaceId, bookId: string) =>
  Effect.flatMap(AddressBooksRepo, (repo) => repo.get(workspaceId, bookId));

test("a probe wake fires at nextProbeAt; after an edit resets the attempt, a new outage gets its own wake", async () => {
  const result = await run(
    "2026-12-01T09:00:00.000Z",
    Effect.gen(function* () {
      const caller = yield* createWorkspace;
      const books = yield* AddressBooks;
      const book = yield* books.create(caller, {
        name: "Office NAS",
        kind: "carddav",
        url: "https://dav.example.test/books/1/",
      });
      const ws = caller.workspaceId;
      // A refresh failure while healthy opens an outage without bumping probeAttempt.
      yield* AddressBookProbe.recordRefresh(ws, book.id, AddressBookProbe.refreshEvent(outage));
      const opened = yield* healthOf(ws, book.id);
      const first = {
        workspaceId: ws,
        bookId: book.id,
        probeAttempt: 0,
        dueAt: "2026-12-01T10:00:00.000Z",
      };
      yield* suspended(probeRun(first));
      yield* TestClock.setTime(Date.parse("2026-12-01T09:59:00.000Z"));
      yield* Effect.promise(() => Bun.sleep(30));
      const beforeDue = yield* healthOf(ws, book.id);
      yield* TestClock.setTime(Date.parse(first.dueAt));
      const firstOutcome = yield* completed(probeRun(first));
      const healed = yield* healthOf(ws, book.id);

      // Moving the URL resets probeAttempt to 0; the next outage reuses attempt 0.
      yield* TestClock.setTime(Date.parse("2026-12-01T10:10:00.000Z"));
      const current = yield* books.get(caller, book.id);
      yield* books.update(caller, book.id, {
        url: "https://dav.example.test/books/2/",
        expectedRevision: current.revision,
      });
      yield* AddressBookProbe.recordRefresh(ws, book.id, AddressBookProbe.refreshEvent(outage));
      const reopened = yield* healthOf(ws, book.id);
      const second = { ...first, dueAt: "2026-12-01T11:10:00.000Z" };
      yield* suspended(probeRun(second));
      yield* TestClock.setTime(Date.parse(second.dueAt));
      const secondOutcome = yield* completed(probeRun(second));
      return {
        opened,
        beforeDue,
        firstOutcome,
        healed,
        reopened,
        secondOutcome,
        after: yield* healthOf(ws, book.id),
      };
    }),
  );
  expect(result.opened).toMatchObject({
    health: "unstable",
    probeAttempt: 0,
    nextProbeAt: "2026-12-01T10:00:00.000Z",
  });
  expect(result.beforeDue).toMatchObject({ health: "unstable", lastProbeAt: null });
  expect(result.firstOutcome).toBe("applied");
  expect(result.healed).toMatchObject({
    health: "healthy",
    probeAttempt: 1,
    lastProbeAt: "2026-12-01T10:00:00.000Z",
    nextProbeAt: null,
  });
  expect(result.reopened).toMatchObject({
    health: "unstable",
    probeAttempt: 0,
    nextProbeAt: "2026-12-01T11:10:00.000Z",
  });
  expect(result.secondOutcome).toBe("applied");
  expect(result.after).toMatchObject({
    health: "healthy",
    lastProbeAt: "2026-12-01T11:10:00.000Z",
  });
}, 30_000);

/** One `member.joined` event for the Workspace's admins, fanned out by hand (AlertJobsMemory). */
const raiseAndFanOut = (workspaceId: WorkspaceId, key: string) =>
  Effect.gen(function* () {
    const alerts = yield* Alerts;
    yield* (yield* CoreStore).transaction(
      alerts.emit({
        workspaceId,
        params: { topic: "member.joined", version: 1, userId: "joiner", role: "member" },
        actorUserId: null,
        resource: null,
        dedupeKey: key,
      }),
    );
    const startedRef = yield* StartedAlertJobs;
    const jobs = yield* Ref.getAndSet(startedRef, []);
    for (const job of jobs)
      if (job._tag === "Fanout") yield* alertSteps.fanout(job.workspaceId, job.id);
  });

test("a quiet-hours deferral is released at its deliver_after instant by its wake", async () => {
  const result = await run(
    // Tue 2026-12-01 23:30 Prague
    "2026-12-01T22:30:00.000Z",
    Effect.gen(function* () {
      const caller = yield* createWorkspace;
      const inbox = yield* Inbox;
      yield* inbox.setPreferences(
        { userId: alice.userId },
        { quietHours: { enabled: true, start: "22:00", end: "07:00" } },
      );
      yield* raiseAndFanOut(caller.workspaceId, "quiet");
      const repo = yield* NotificationsRepo;
      const deliveries = yield* repo.findDueDeferred("2026-12-02T06:00:00.000Z");
      const wake = { deliverAfter: "2026-12-02T06:00:00.000Z" };
      yield* suspended(releaseRun(wake));
      const startedRef = yield* StartedAlertJobs;
      yield* Ref.set(startedRef, []);
      yield* TestClock.setTime(Date.parse("2026-12-02T05:59:00.000Z"));
      yield* Effect.promise(() => Bun.sleep(30));
      const early = yield* Ref.get(startedRef);
      yield* TestClock.setTime(Date.parse(wake.deliverAfter));
      const released = yield* completed(releaseRun(wake));
      const rows = yield* Effect.forEach(deliveries, (d) => repo.getDelivery(d.workspaceId, d.id), {
        concurrency: 1,
      });
      return {
        deliveries,
        early,
        released,
        statuses: Arr.map(rows, (r) => r.status),
        started: yield* Ref.get(startedRef),
      };
    }),
  );
  expect(result.deliveries).toHaveLength(1);
  expect(result.deliveries[0]).toMatchObject({
    status: "deferred",
    target: { _tag: "Email", address: alice.email },
    deliverAfter: "2026-12-02T06:00:00.000Z",
  });
  expect(result.early).toEqual([]);
  expect(result.released).toBe(1);
  expect(result.statuses).toEqual(["queued"]);
  const row = result.deliveries[0];
  expect(result.started).toEqual(
    row === undefined ? [] : [{ _tag: "Dispatch", workspaceId: row.workspaceId, id: row.id }],
  );
}, 30_000);

test("a digest wake sends at its slot and arms the next one; a stale slot's wake is a no-op", async () => {
  const result = await run(
    // Tue 2026-12-01 23:30 Prague; the next daily slot is Wed 08:00 = 07:00Z.
    "2026-12-01T22:30:00.000Z",
    Effect.gen(function* () {
      const caller = yield* createWorkspace;
      const inbox = yield* Inbox;
      yield* inbox.setPreferences(
        { userId: alice.userId },
        {
          preferences: [
            { topic: "member.joined", channel: "email", enabled: true, digestMode: "daily" },
          ],
        },
      );
      const slot = {
        userId: alice.userId,
        kind: "daily" as const,
        slot: "2026-12-02T07:00:00.000Z",
      };
      yield* suspended(digestRun(slot));
      yield* TestClock.setTime(Date.parse("2026-12-01T22:31:00.000Z"));
      yield* raiseAndFanOut(caller.workspaceId, "digest");
      // A wake for a slot that is not the user's current one at its instant.
      const stale = { ...slot, slot: "2026-12-02T13:00:00.000Z" };
      yield* DigestWakeWorkflow.execute(stale, { discard: true, detached: true });
      yield* suspended(digestRun(stale));
      const capture = yield* CaptureEmailSender;
      const before = (yield* Ref.get(capture.sent)).length;
      yield* TestClock.setTime(Date.parse(slot.slot));
      const sent = yield* completed(digestRun(slot));
      const afterSlot = yield* Ref.get(capture.sent);
      const next = { ...slot, slot: "2026-12-03T07:00:00.000Z" };
      yield* suspended(digestRun(next));
      yield* TestClock.setTime(Date.parse(stale.slot));
      const staleOutcome = yield* completed(digestRun(stale));
      return {
        before,
        sent,
        recipients: Arr.map(afterSlot, (m) => m.message.to),
        staleOutcome,
        afterStale: (yield* Ref.get(capture.sent)).length,
      };
    }),
  );
  expect(result.sent).toBe("sent");
  expect(result.recipients.slice(result.before)).toEqual([[alice.email]]);
  expect(result.staleOutcome).toBe("stale");
  expect(result.afterStale).toBe(result.before + 1);
}, 30_000);
