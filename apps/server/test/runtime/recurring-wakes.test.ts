import { expect, test } from "bun:test";
import { RecurringModule, type RecurringWake, RecurringWakeups } from "@kvitbit/core";
import { RequestedRecurringWakes } from "@kvitbit/core/testing";
import {
  Caller,
  ContactId,
  Contacts,
  IsoDate,
  type TemplateSchedule,
  Templates,
  UserId,
  type WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { makeCronHandlers } from "../../src/runtime/crons";
import { runWake } from "../../src/runtime/recurringWake";
import { RecurringIssuanceWorkflow } from "../../src/runtime/workflows";
import { RecurringWakeupsLive } from "../../src/wiring/workflows";
import { runSqlCore } from "../persistence/conformance/sqlCore";

const d = (s: string) => IsoDate.make(s);
const owner = {
  userId: UserId.make("01950000-0000-7000-8000-0000000000a1"),
  name: "Owner",
  email: "owner@example.test",
};
const MONTHLY: TemplateSchedule = {
  every: { months: 1 },
  startOn: d("2026-12-01"),
  issueAs: "invoice",
  autoSend: false,
};
/** 2026-12-01 00:00 Prague (CET) is 2026-11-30T23:00Z; the wake fires one minute later. */
const BEFORE_WAKE = Date.parse("2026-11-30T23:00:30Z");
const AFTER_WAKE = Date.parse("2026-11-30T23:01:30Z");

/** A memory engine that also records the execution id of every start it receives. */
const recordingEngine = (started: Array<string>) =>
  WorkflowEngine.WorkflowEngine.pipe(
    Effect.map((engine) =>
      WorkflowEngine.WorkflowEngine.of({
        ...engine,
        execute: (workflow, options) =>
          Effect.andThen(
            Effect.sync(() => started.push(options.executionId)),
            engine.execute(workflow, options),
          ),
      }),
    ),
    Layer.effect(WorkflowEngine.WorkflowEngine),
    Layer.provide(WorkflowEngine.layerMemory),
  );

/** The RecurringIssuance handler and the real `RecurringWakeups` binding on one memory engine. */
const workflowsRecording = (started: Array<string>) =>
  Layer.mergeAll(RecurringIssuanceWorkflow.toLayer(runWake), RecurringWakeupsLive).pipe(
    Layer.provideMerge(recordingEngine(started)),
  );
const workflows = workflowsRecording([]);

const decodeView = Schema.decodeUnknownEffect(RecurringModule.TemplateViewSchema);

/** Workspace, Contact (with a billing email) and a Template scheduled `schedule`. */
const setup = (schedule: TemplateSchedule) =>
  Effect.gen(function* () {
    const caller = yield* (yield* Workspaces).create(
      Caller.account({ ...owner, channel: "web", locale: "cs" }),
      { name: "Recurring fixture" },
    );
    const contacts = yield* Contacts;
    const contact = yield* contacts.save(caller, {
      name: "Buyer",
      roles: ["customer"],
      billingEmails: ["buyer@example.test"],
    });
    const contactId = yield* Schema.decodeUnknownEffect(ContactId)(contact["id"]);
    const templates = yield* Templates;
    const savedView = yield* templates.save(caller, {
      name: "Monthly hosting",
      kind: "invoice",
      contact: contactId,
      lines: [
        {
          description: "Hosting",
          quantity: BigDecimal.fromBigInt(1n),
          unitPrice: BigDecimal.fromBigInt(1250n),
        },
      ],
      due: { inDays: 14 },
    });
    const saved = yield* decodeView(savedView);
    const scheduledView = yield* templates.schedule(caller, saved.id, schedule, 1);
    const scheduled = yield* decodeView(scheduledView);
    return { caller, contactId, contact, templateId: saved.id, revision: scheduled.revision };
  });

/** Starts every wake core requested (after commit) through the real binding; returns them. */
const drain = Effect.gen(function* () {
  const requested = yield* RequestedRecurringWakes;
  const wakes = yield* Ref.getAndSet(requested, []);
  const wakeups = yield* RecurringWakeups;
  yield* Effect.forEach(wakes, (wake) => wakeups.schedule(wake), {
    discard: true,
    concurrency: 1,
  });
  return wakes;
});

const resultOf = (wake: RecurringWake) =>
  Effect.gen(function* () {
    const executionId = yield* RecurringIssuanceWorkflow.executionId(wake);
    for (let wait = 0; wait < 100; wait++) {
      const result = yield* RecurringIssuanceWorkflow.poll(executionId);
      if (Option.isSome(result)) return result.value;
      yield* Effect.promise(() => Bun.sleep(5));
    }
    return yield* Effect.die(new Error("The wake did not reach a durable state"));
  });

/** Waits for `wake` to finish and returns its outcome. */
const outcomeOf = (wake: RecurringWake) =>
  Effect.gen(function* () {
    for (let wait = 0; wait < 100; wait++) {
      const result = yield* resultOf(wake);
      if (result._tag === "Complete") return result.exit;
      yield* Effect.promise(() => Bun.sleep(5));
    }
    return yield* Effect.die(new Error("The wake did not complete"));
  });

const documentsOf = (workspaceId: WorkspaceId) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{ readonly occurrence: string }>`SELECT occurrence::text AS occurrence FROM documents
      WHERE workspace_id = ${workspaceId} AND schedule_id IS NOT NULL ORDER BY occurrence`,
  ).pipe(Effect.map(EffectArray.map((row) => row.occurrence)));

/** The single wake requested; any other count fails the scenario. */
const only = (wakes: ReadonlyArray<RecurringWake>) =>
  wakes.length === 1
    ? Option.match(EffectArray.head(wakes), {
        onNone: () => Effect.die("Expected one wake"),
        onSome: Effect.succeed,
      })
    : Effect.die(`Expected one wake, got ${wakes.length}`);

/** Drains the requested wakes and expects exactly one. */
const drainOne = Effect.flatMap(drain, only);

test("a wake issues its occurrence at the due instant, not before, and wakes the next one", async () => {
  const exit = await runSqlCore({
    options: { users: [owner] },
    effect: Effect.gen(function* () {
      const { caller } = yield* setup(MONTHLY);
      const wake = yield* drainOne;
      expect(wake).toMatchObject({ occurrence: "2026-12-01", revision: 1 });
      expect((yield* resultOf(wake))._tag).toBe("Suspended");
      yield* TestClock.setTime(BEFORE_WAKE);
      yield* Effect.promise(() => Bun.sleep(50));
      const early = {
        result: (yield* resultOf(wake))._tag,
        docs: yield* documentsOf(caller.workspaceId),
      };
      yield* TestClock.setTime(AFTER_WAKE);
      const outcome = yield* outcomeOf(wake);
      const next = yield* Effect.flatMap(RequestedRecurringWakes, Ref.get).pipe(
        Effect.flatMap(only),
      );
      return { early, outcome, docs: yield* documentsOf(caller.workspaceId), next };
    }).pipe(Effect.provide(workflows)),
  });
  expect(exit._tag).toBe("Success");
  if (exit._tag !== "Success") return;
  const r = exit.value;
  expect(r.early).toEqual({ result: "Suspended", docs: [] });
  expect(r.outcome).toMatchObject({ _tag: "Success", value: "issued" });
  expect(r.docs).toEqual(["2026-12-01"]);
  expect(r.next).toMatchObject({ occurrence: "2027-01-01", revision: 2 });
});

test("a run that pauses, then a resume: the held occurrence issues exactly once (new key)", async () => {
  const exit = await runSqlCore({
    options: { users: [owner] },
    effect: Effect.gen(function* () {
      const s = yield* setup({ ...MONTHLY, startOn: d("2026-11-23"), autoSend: true });
      const contacts = yield* Contacts;
      const withEmail = { name: "Buyer", roles: ["customer" as const] };
      const dropped = yield* contacts.save(s.caller, {
        ...withEmail,
        id: s.contactId,
        expectedRevision: s.contact.revision,
        billingEmails: [],
      });
      // Due today: the wake runs at once and pauses (auto-send without a billing email).
      const first = yield* drainOne;
      const paused = yield* outcomeOf(first);
      yield* contacts.save(s.caller, {
        ...withEmail,
        id: s.contactId,
        expectedRevision: dropped.revision,
        billingEmails: ["buyer@example.test"],
      });
      const templates = yield* Templates;
      yield* templates.resume(s.caller, s.templateId);
      const second = yield* drainOne;
      const issued = yield* outcomeOf(second);
      // Starting the first wake again replays its stored reply and issues nothing more.
      const wakeups = yield* RecurringWakeups;
      yield* wakeups.schedule(first);
      const replay = yield* outcomeOf(first);
      return {
        first,
        second,
        paused,
        issued,
        replay,
        docs: yield* documentsOf(s.caller.workspaceId),
      };
    }).pipe(Effect.provide(workflows)),
  });
  expect(exit._tag).toBe("Success");
  if (exit._tag !== "Success") return;
  const r = exit.value;
  expect(r.paused).toMatchObject({ _tag: "Success", value: "paused" });
  expect(r.second.occurrence).toBe(r.first.occurrence);
  expect(r.second.revision).toBeGreaterThan(r.first.revision);
  expect(r.issued).toMatchObject({ _tag: "Success", value: "issued" });
  expect(r.replay).toMatchObject({ _tag: "Success", value: "paused" });
  expect(r.docs).toEqual(["2026-11-23"]);
});

test("an edit supersedes the pending wake; only the new revision issues", async () => {
  const exit = await runSqlCore({
    options: { users: [owner] },
    effect: Effect.gen(function* () {
      const s = yield* setup(MONTHLY);
      const stale = yield* drainOne;
      const templates = yield* Templates;
      yield* templates.schedule(
        s.caller,
        s.templateId,
        { ...MONTHLY, startOn: d("2026-12-05") },
        s.revision,
      );
      const current = yield* drainOne;
      yield* TestClock.setTime(AFTER_WAKE);
      const superseded = yield* outcomeOf(stale);
      const docsAfterStale = yield* documentsOf(s.caller.workspaceId);
      const pending = (yield* resultOf(current))._tag;
      yield* TestClock.setTime(Date.parse("2026-12-04T23:01:30Z"));
      const issued = yield* outcomeOf(current);
      return {
        stale,
        current,
        superseded,
        docsAfterStale,
        pending,
        issued,
        docs: yield* documentsOf(s.caller.workspaceId),
      };
    }).pipe(Effect.provide(workflows)),
  });
  expect(exit._tag).toBe("Success");
  if (exit._tag !== "Success") return;
  const r = exit.value;
  expect(r.stale).toMatchObject({ occurrence: "2026-12-01", revision: 1 });
  expect(r.current).toMatchObject({ occurrence: "2026-12-05", revision: 2 });
  expect(r.superseded).toMatchObject({ _tag: "Success", value: "superseded" });
  expect(r.docsAfterStale).toEqual([]);
  expect(r.pending).toBe("Suspended");
  expect(r.issued).toMatchObject({ _tag: "Success", value: "issued" });
  expect(r.docs).toEqual(["2026-12-05"]);
});

test("the daily safety-net sweep joins a pending wake: one execution, one document", async () => {
  const started: Array<string> = [];
  const exit = await runSqlCore({
    options: { users: [owner] },
    effect: Effect.gen(function* () {
      const s = yield* setup(MONTHLY);
      const wake = yield* drainOne;
      // 00:00:30 Prague: the occurrence is due by date, the wake still sleeps until 00:01.
      yield* TestClock.setTime(BEFORE_WAKE);
      const sweep = makeCronHandlers().recurringSweep;
      yield* sweep;
      const woken = yield* RecurringIssuanceWorkflow.executionId(wake);
      const beforeWake = yield* documentsOf(s.caller.workspaceId);
      yield* TestClock.setTime(AFTER_WAKE);
      const outcome = yield* outcomeOf(wake);
      yield* sweep;
      yield* Effect.promise(() => Bun.sleep(50));
      return { woken, beforeWake, outcome, docs: yield* documentsOf(s.caller.workspaceId) };
    }).pipe(Effect.provide(workflowsRecording(started))),
  });
  expect(exit._tag).toBe("Success");
  if (exit._tag !== "Success") return;
  const r = exit.value;
  // The wake and the sweep tick started one execution; the second tick found nothing due.
  expect(started).toEqual([r.woken, r.woken]);
  expect(r.beforeWake).toEqual([]);
  expect(r.outcome).toMatchObject({ _tag: "Success", value: "issued" });
  expect(r.docs).toEqual(["2026-12-01"]);
});
