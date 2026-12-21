import { describe, expect, test } from "bun:test";
import type { TemplateSchedule } from "@kvitbit/domain/contract";
import {
  AddressBookId,
  Invalid,
  IsoDate,
  type ScheduleId,
  ScheduleId as ScheduleIdSchema,
  TemplateId as TemplateIdSchema,
  Templates,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import type { RecurringWake, ScheduleRow } from "../../../src/modules/recurring";
import { RecurringRepo, wakeDueAt, wakeKey, wakeStatus } from "../../../src/modules/recurring";
import {
  ADDRESS_BOOK_DAMAGED,
  pauseForContacts,
  resumeForContacts,
} from "../../../src/modules/recurring/addressBook";
import { RecurringIssuance } from "../../../src/runtime";
import { IdGeneratorTest } from "../../../src/shared/ids";
import { CoreStore } from "../../../src/store/CoreStore";
import { RequestedRecurringWakes } from "../../../src/testing";
import { member, WORKSPACE_A } from "../../helpers";
import { TestCaller } from "../../helpers/callerContext";
import { as, DocumentsStub, job, ok, scenario, templateInput, templateView } from "./fixtures";

const d = (s: string) => IsoDate.make(s);

const MONTHLY: TemplateSchedule = {
  every: { months: 1 },
  startOn: d("2026-11-23"),
  issueAs: "invoice",
  autoSend: false,
};

const requested = Effect.flatMap(RequestedRecurringWakes, Ref.get);
const clearRequested = Effect.flatMap(RequestedRecurringWakes, (r) => Ref.set(r, []));
const pairs = (wakes: ReadonlyArray<RecurringWake>) =>
  EffectArray.map(wakes, (w) => `${w.occurrence}@${w.revision}`);

const setup = (schedule: TemplateSchedule) =>
  Effect.gen(function* () {
    const caller = yield* TestCaller;
    const t = yield* Templates;
    const saved = yield* t.save(caller, templateInput());
    const created = yield* templateView(saved);
    const withSchedule = yield* t.schedule(caller, created.id, schedule, 1);
    const scheduled = yield* templateView(withSchedule);
    if (scheduled.schedule === null) return yield* Effect.die("Expected an attached schedule");
    return {
      templateId: created.id,
      scheduleId: scheduled.schedule.id,
      revision: scheduled.revision,
    };
  });

const sweep = Effect.flatMap(RecurringIssuance, (r) =>
  r.sweep((caller, decision) =>
    Effect.asVoid(r.run(caller, decision.scheduleId, decision.occurrence)),
  ),
);

const scheduleRow = (id: ScheduleId) =>
  Effect.flatMap(CoreStore, (store) =>
    Effect.flatMap(RecurringRepo, (repo) => store.transaction(repo.lockSchedule(WORKSPACE_A, id))),
  ).pipe(Effect.orDie);

const check = (wake: RecurringWake) =>
  Effect.flatMap(RecurringIssuance, (r) => r.check(wake)).pipe(Effect.map((s) => s._tag));

describe("RecurringWakeups: every write that leaves a runnable schedule requests a wake", () => {
  test("create, edit, advance and resume request (occurrence, revision); pauses do not", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        // A future schedule: created now, edited before it is due.
        const future = yield* setup({ ...MONTHLY, startOn: d("2026-12-01") });
        const created = yield* requested;
        yield* clearRequested;
        const t = yield* Templates;
        yield* t.schedule(
          member("owner"),
          future.templateId,
          { ...MONTHLY, startOn: d("2026-12-05") },
          future.revision,
        );
        const edited = yield* requested;
        yield* clearRequested;

        // A due schedule: the run pauses on a Documents failure, then resume and issue.
        const due = yield* setup(MONTHLY);
        yield* clearRequested;
        const stub = yield* DocumentsStub;
        yield* Ref.set(
          stub.failNextIssue,
          Invalid.make({ issues: [{ path: ["contact"], code: "document.buyer_vat_id_required" }] }),
        );
        yield* sweep;
        const paused = yield* requested;
        yield* t.resume(member("owner"), due.templateId);
        const resumed = yield* requested;
        yield* clearRequested;
        yield* sweep;
        const advanced = yield* requested;
        const row = yield* scheduleRow(due.scheduleId);
        return { created, edited, paused, resumed, advanced, row };
      }),
    );
    const r = ok(exit);
    expect(pairs(r.created)).toEqual(["2026-12-01@1"]);
    expect(pairs(r.edited)).toEqual(["2026-12-05@2"]);
    // The failed run pauses (revision 2) and requests nothing.
    expect(r.paused).toEqual([]);
    // Resume keeps the held occurrence under a new revision, hence a new workflow key.
    expect(pairs(r.resumed)).toEqual(["2026-11-23@3"]);
    expect(pairs(r.advanced)).toEqual(["2026-12-23@4"]);
    expect(r.row.revision).toBe(4);
  });

  test("detaching the schedule requests no wake", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        const s = yield* setup({ ...MONTHLY, startOn: d("2026-12-01") });
        yield* clearRequested;
        const t = yield* Templates;
        yield* t.schedule(member("owner"), s.templateId, null, s.revision);
        return yield* requested;
      }),
    );
    const r = ok(exit);
    expect(r).toEqual([]);
  });

  test("health changes count every affected schedule once across repeated calls", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* setup(MONTHLY);
        yield* setup(MONTHLY);
        const store = yield* CoreStore;
        const bookId = AddressBookId.make("01900000-0000-7000-8000-0000000b0001");
        const health = (write: typeof pauseForContacts) =>
          store
            .transaction(
              write(WORKSPACE_A, bookId, [templateInput().contact], ADDRESS_BOOK_DAMAGED),
            )
            .pipe(Effect.provide(IdGeneratorTest));
        const paused = yield* health(pauseForContacts);
        const pausedAgain = yield* health(pauseForContacts);
        const resumed = yield* health(resumeForContacts);
        const resumedAgain = yield* health(resumeForContacts);
        return { paused, pausedAgain, resumed, resumedAgain };
      }),
    );
    const counts = ok(exit);
    expect(counts).toEqual({ paused: 2, pausedAgain: 0, resumed: 2, resumedAgain: 0 });
  });

  test("a health resume requests the held occurrence's wake; a health pause does not", async () => {
    const contact = templateInput().contact;
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        const s = yield* setup(MONTHLY);
        yield* clearRequested;
        const store = yield* CoreStore;
        const bookId = AddressBookId.make("01900000-0000-7000-8000-0000000b0001");
        const health = (write: typeof pauseForContacts) =>
          store
            .transaction(write(WORKSPACE_A, bookId, [contact], ADDRESS_BOOK_DAMAGED))
            .pipe(Effect.provide(IdGeneratorTest));
        yield* health(pauseForContacts);
        const afterPause = yield* requested;
        yield* health(resumeForContacts);
        return { afterPause, afterResume: yield* requested, row: yield* scheduleRow(s.scheduleId) };
      }),
    );
    const r = ok(exit);
    expect(r.afterPause).toEqual([]);
    expect(pairs(r.afterResume)).toEqual([`2026-11-23@${r.row.revision}`]);
  });
});

describe("RecurringIssuance.check", () => {
  test("early before the Prague date, due on it, superseded once the revision moves", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        const s = yield* setup({ ...MONTHLY, startOn: d("2026-12-01") });
        const [wake] = yield* requested;
        if (wake === undefined) return yield* Effect.die("Expected a wake");
        const early = yield* check(wake);
        // 00:00:30 Prague (CET) on the occurrence: already that date.
        yield* TestClock.setTime(Date.parse("2026-11-30T23:00:30Z"));
        const due = yield* check(wake);
        yield* RecurringIssuance.pipe(
          Effect.flatMap((svc) =>
            svc.run(job(s.scheduleId)(wake.occurrence), s.scheduleId, wake.occurrence),
          ),
          as(job(s.scheduleId)(wake.occurrence)),
        );
        const afterIssue = yield* check(wake);
        const missing = yield* check({
          ...wake,
          scheduleId: ScheduleIdSchema.make("01900000-0000-7000-8000-0000000e9999"),
        });
        return { early, due, afterIssue, missing };
      }),
    );
    const r = ok(exit);
    expect(r).toEqual({
      early: "Early",
      due: "Due",
      afterIssue: "Superseded",
      missing: "Superseded",
    });
  });
});

describe("wakeStatus and wakeDueAt", () => {
  const wake: RecurringWake = {
    workspaceId: WORKSPACE_A,
    scheduleId: ScheduleIdSchema.make("01900000-0000-7000-8000-0000000e0001"),
    occurrence: d("2026-11-23"),
    revision: 3,
  };
  const row = (overrides: Partial<ScheduleRow> = {}): ScheduleRow => ({
    id: wake.scheduleId,
    workspaceId: WORKSPACE_A,
    revision: 3,
    templateId: TemplateIdSchema.make("01900000-0000-7000-8000-0000000f0001"),
    cadenceUnit: "months",
    cadenceInterval: 1,
    startOn: d("2026-01-23"),
    endOn: null,
    issueAs: "invoice",
    autoSend: false,
    nextOccurrence: d("2026-11-23"),
    pausedAt: null,
    pause: null,
    catchUpThrough: null,
    detachedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });

  test("only a current revision issues; a current early wake sleeps again", () => {
    expect(wakeStatus(row(), wake, d("2026-11-23"))).toEqual({ _tag: "Due" });
    expect(wakeStatus(row(), wake, d("2026-11-30"))).toEqual({ _tag: "Due" });
    expect(wakeStatus(row(), wake, d("2026-11-22"))).toEqual({
      _tag: "Early",
      dueAtMs: wakeDueAt(wake.occurrence),
    });
    for (const stale of [
      row({ revision: 4 }),
      row({ pausedAt: "2026-11-22T10:00:00Z" }),
      row({ detachedAt: "2026-11-22T10:00:00Z" }),
      row({ nextOccurrence: d("2026-12-23") }),
      row({ nextOccurrence: null }),
      null,
    ]) {
      expect(wakeStatus(stale, wake, d("2026-11-23"))).toEqual({ _tag: "Superseded" });
    }
  });

  test("the wake fires one minute after Prague midnight in both seasons", () => {
    expect(wakeDueAt(d("2026-11-23"))).toBe(Date.parse("2026-11-22T23:01:00Z"));
    expect(wakeDueAt(d("2026-07-01"))).toBe(Date.parse("2026-06-30T22:01:00Z"));
    expect(wakeKey(wake)).toBe(`${wake.scheduleId}:2026-11-23:3`);
  });
});
