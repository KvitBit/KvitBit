import { expect, test } from "bun:test";
import {
  AddressBookId,
  Conflict,
  Forbidden,
  Invalid,
  IsoDate,
  NotFound,
  Templates,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import { DocumentContacts } from "../../../src/modules/documents/ports";
import {
  makeTemplates,
  ONE_ATTACHED_PER_TEMPLATE,
  RecurringRepo,
  RUN_PER_OCCURRENCE,
} from "../../../src/modules/recurring";
import {
  ADDRESS_BOOK_DAMAGED,
  pauseForContacts,
  resumeForContacts,
} from "../../../src/modules/recurring/addressBook";
import { makeRecurringIssuance } from "../../../src/modules/recurring/issuance";
import { RecurringIssuance } from "../../../src/runtime";
import { IdGeneratorTest } from "../../../src/shared/ids";
import { CoreStore, StoreUnavailable, UniqueViolation } from "../../../src/store/CoreStore";
import { member, WORKSPACE_A, WORKSPACE_B } from "../../helpers";
import { DocumentsStub, job, ok, scenario, templateInput, templateView } from "./fixtures";

const owner = member("owner");
const run = scenario(owner);
const outage = () => Effect.fail(StoreUnavailable.make({}));
const database = Unavailable.make({ dependency: "database" });
const occurrence = IsoDate.make("2026-11-23");
const monthly = {
  every: { months: 1 },
  startOn: occurrence,
  issueAs: "invoice",
  autoSend: true,
} as const;
const create = Effect.gen(function* () {
  const t = yield* Templates;
  const saved = yield* t.save(owner, templateInput());
  return yield* templateView(saved);
});
const schedule = Effect.gen(function* () {
  const t = yield* Templates;
  const { id } = yield* create;
  const saved = yield* t.schedule(owner, id, monthly, 1);
  const view = yield* templateView(saved);
  if (view.schedule === null) return yield* Effect.die("Expected a schedule");
  return view.schedule.id;
});

test("template reads and edits report an unavailable schedule instead of treating it as absent", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const { id } = yield* create;
      const repo = yield* RecurringRepo;
      const t = yield* makeTemplates.pipe(
        Effect.provideService(RecurringRepo, { ...repo, attachedSchedule: outage }),
      );
      return {
        get: yield* Effect.flip(t.get(owner, id)),
        list: yield* Effect.flip(t.list(owner)),
        archive: yield* Effect.flip(t.archive(owner, id)),
        resume: yield* Effect.flip(t.resume(owner, id)),
        schedule: yield* Effect.flip(t.schedule(owner, id, monthly, 1)),
      };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual({
    get: database,
    list: database,
    archive: database,
    resume: database,
    schedule: database,
  });
});

test("an unavailable schedule history blocks both run listing and schedule creation", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const { id } = yield* create;
      const repo = yield* RecurringRepo;
      const t = yield* makeTemplates.pipe(
        Effect.provideService(RecurringRepo, { ...repo, schedulesOfTemplate: outage }),
      );
      return {
        runs: yield* Effect.flip(t.runs(owner, id)),
        schedule: yield* Effect.flip(t.schedule(owner, id, monthly, 1)),
      };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual({ runs: database, schedule: database });
});

test("auto-send cannot be enabled when billing email lookup fails", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const { id } = yield* create;
      const contacts = yield* DocumentContacts;
      const t = yield* makeTemplates.pipe(
        Effect.provideService(DocumentContacts, { ...contacts, forDocument: outage }),
      );
      return yield* Effect.flip(t.schedule(owner, id, monthly, 1));
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual(database);
});

test("an audit outage rolls back a new template", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const store = yield* CoreStore;
      const t = yield* makeTemplates.pipe(
        Effect.provideService(CoreStore, { ...store, audit: { ...store.audit, append: outage } }),
      );
      const error = yield* Effect.flip(t.save(owner, templateInput()));
      return { error, templates: yield* t.list(owner) };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual({ error: database, templates: [] });
});

test("template use reports a failed lookup before creating a document", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const { id } = yield* create;
      const repo = yield* RecurringRepo;
      const t = yield* makeTemplates.pipe(
        Effect.provideService(RecurringRepo, { ...repo, getTemplate: outage }),
      );
      return yield* Effect.flip(t.use(owner, id));
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual(database);
});

for (const error of [
  database,
  Forbidden.make({ action: "document.issue" }),
  Invalid.make({ issues: [{ path: ["contact"], code: "document.buyer_vat_id_required" }] }),
]) {
  test(`manual template issuance preserves ${error._tag} from Documents`, async () => {
    const exit = await run(
      Effect.gen(function* () {
        const { id } = yield* create;
        const t = yield* Templates;
        const stub = yield* DocumentsStub;
        yield* Ref.set(stub.failNextIssue, error);
        return yield* Effect.flip(t.use(owner, id, { as: "issued" }));
      }),
    );
    const result = ok(exit);
    expect(result).toEqual(error);
  });
}

test("a documents-only token cannot list templates or their runs", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const { id } = yield* create;
      const t = yield* Templates;
      const caller = member("owner", { scopes: ["documents:write"] });
      return {
        list: yield* Effect.flip(t.list(caller)),
        runs: yield* Effect.flip(t.runs(caller, id)),
      };
    }),
  );
  const denied = Forbidden.make({ action: "template.read" });
  const result = ok(exit);
  expect(result).toEqual({ list: denied, runs: denied });
});

test("address book health changes fail when affected schedules cannot be enumerated", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const repo = yield* RecurringRepo;
      const store = yield* CoreStore;
      const contacts = [templateInput().contact];
      const bookId = AddressBookId.make("01900000-0000-7000-8000-0000000b0001");
      const change = (operation: typeof pauseForContacts) =>
        store
          .transaction(operation(WORKSPACE_A, bookId, contacts, ADDRESS_BOOK_DAMAGED))
          .pipe(
            Effect.provideService(RecurringRepo, { ...repo, listTemplates: outage }),
            Effect.flip,
          );
      return { pause: yield* change(pauseForContacts), resume: yield* change(resumeForContacts) };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual({ pause: StoreUnavailable.make({}), resume: StoreUnavailable.make({}) });
});

test("a database outage cannot appear as a stale wake, skipped step or empty send backlog", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const scheduleId = yield* schedule;
      const caller = job(scheduleId)(occurrence);
      const repo = yield* RecurringRepo;
      const r = yield* makeRecurringIssuance.pipe(
        Effect.provideService(RecurringRepo, {
          ...repo,
          lockSchedule: outage,
          pendingSendRuns: outage,
          dueSchedules: outage,
        }),
      );
      return {
        check: yield* Effect.flip(
          r.check({ workspaceId: WORKSPACE_A, scheduleId, occurrence, revision: 1 }),
        ),
        pause: yield* Effect.flip(r.pauseMissed(caller, scheduleId, occurrence)),
        send: yield* Effect.flip(r.send(caller, scheduleId, occurrence)),
        sweep: yield* Effect.flip(r.sweep(() => Effect.void)),
        backlog: yield* Effect.flip(r.pendingSends(0)),
      };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual({
    check: database,
    pause: database,
    send: database,
    backlog: database,
    sweep: database,
  });
});

test("a job in another workspace cannot run, send or pause the schedule", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const id = yield* schedule;
      const caller = job(id)(occurrence, WORKSPACE_B);
      const r = yield* RecurringIssuance;
      return {
        id,
        run: yield* Effect.flip(r.run(caller, id, occurrence)),
        send: yield* Effect.flip(r.send(caller, id, occurrence)),
        pause: yield* Effect.flip(r.pauseMissed(caller, id, occurrence)),
        member: yield* Effect.flip(r.run(owner, id, occurrence)),
      };
    }),
  );
  const { id, ...errors } = ok(exit);
  const missing = NotFound.make({ entity: "Schedule", id });
  expect(errors).toEqual({
    run: missing,
    send: missing,
    pause: missing,
    member: Forbidden.make({ action: "document.issue" }),
  });
});

for (const error of [database, Conflict.make({ reason: "revision_changed", currentRevision: 2 })]) {
  test(`retry after a send ${error._tag} reuses the issued document`, async () => {
    const exit = await run(
      Effect.gen(function* () {
        const id = yield* schedule;
        const caller = job(id)(occurrence);
        const r = yield* RecurringIssuance;
        const stub = yield* DocumentsStub;
        yield* Ref.set(stub.failNextSend, error);
        const failure = yield* Effect.flip(r.run(caller, id, occurrence));
        const retry = yield* r.run(caller, id, occurrence);
        return { failure, send: retry.send?._tag, attempts: yield* Ref.get(stub.attempts) };
      }),
    );
    const result = ok(exit);
    expect(result).toEqual({ failure: error, send: "Queued", attempts: { issue: 1, send: 2 } });
  });
}

const defectOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) && exit.cause.pipe(Cause.findDefect, Result.getOrUndefined);

test("a missing schedule under lock cannot silently detach it during archive", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const { id } = yield* create;
      const t = yield* Templates;
      const saved = yield* t.schedule(owner, id, monthly, 1);
      const view = yield* templateView(saved);
      if (view.schedule === null) return yield* Effect.die("Expected a schedule");
      const missing = NotFound.make({ entity: "Schedule", id: view.schedule.id });
      const repo = yield* RecurringRepo;
      const broken = yield* makeTemplates.pipe(
        Effect.provideService(RecurringRepo, { ...repo, lockSchedule: () => Effect.fail(missing) }),
      );
      const error = yield* Effect.flip(broken.archive(owner, id));
      return { error, missing, current: yield* t.get(owner, id), saved };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const { error, missing, current, saved } = ok(exit);
  expect(error).toEqual(missing);
  expect(current).toEqual(saved);
});

test("unique violations during template and schedule creation remain defects", async () => {
  const primary = UniqueViolation.make({ collection: "templates", constraint: "primary" });
  const attached = UniqueViolation.make({
    collection: "schedules",
    constraint: ONE_ATTACHED_PER_TEMPLATE,
  });
  const exit = await run(
    Effect.gen(function* () {
      const { id } = yield* create;
      const repo = yield* RecurringRepo;
      const t = yield* makeTemplates.pipe(
        Effect.provideService(RecurringRepo, {
          ...repo,
          insertTemplate: () => Effect.fail(primary),
          insertSchedule: () => Effect.fail(attached),
        }),
      );
      const save = yield* Effect.exit(t.save(owner, templateInput()));
      const attach = yield* Effect.exit(t.schedule(owner, id, monthly, 1));
      return { save: defectOf(save), attach: defectOf(attach) };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual({ save: primary, attach: attached });
});

const duplicateRun = UniqueViolation.make({
  collection: "schedule_runs",
  constraint: RUN_PER_OCCURRENCE,
});

test("a failed run update rolls back the queued delivery and leaves the send pending", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const id = yield* schedule;
      const caller = job(id)(occurrence);
      const r = yield* RecurringIssuance;
      yield* r.issue(caller, id, occurrence);
      const repo = yield* RecurringRepo;
      const broken = yield* makeRecurringIssuance.pipe(
        Effect.provideService(RecurringRepo, {
          ...repo,
          updateRun: () => Effect.fail(duplicateRun),
        }),
      );
      const sent = yield* Effect.exit(broken.send(caller, id, occurrence));
      const stub = yield* DocumentsStub;
      const deliveries = yield* stub.deliveries(WORKSPACE_A);
      const retry = yield* r.send(caller, id, occurrence);
      return { defect: defectOf(sent), deliveries, retry: retry._tag };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual({ defect: duplicateRun, deliveries: [], retry: "Queued" });
});

test("a missed occurrence can be paused again after a revision race or failed run insert", async () => {
  const conflict = Conflict.make({ reason: "revision_changed", currentRevision: 2 });
  const exit = await run(
    Effect.gen(function* () {
      const id = yield* schedule;
      const caller = job(id)(occurrence);
      yield* TestClock.setTime(Date.parse("2026-12-03T09:00:00Z"));
      const repo = yield* RecurringRepo;
      const raced = yield* makeRecurringIssuance.pipe(
        Effect.provideService(RecurringRepo, {
          ...repo,
          updateSchedule: () => Effect.fail(conflict),
        }),
      );
      const broken = yield* makeRecurringIssuance.pipe(
        Effect.provideService(RecurringRepo, {
          ...repo,
          insertRun: () => Effect.fail(duplicateRun),
        }),
      );
      const race = yield* Effect.flip(raced.pauseMissed(caller, id, occurrence));
      const failed = yield* Effect.exit(broken.pauseMissed(caller, id, occurrence));
      const r = yield* RecurringIssuance;
      const retry = yield* r.pauseMissed(caller, id, occurrence);
      return { race, defect: defectOf(failed), retry: retry._tag };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const result = ok(exit);
  expect(result).toEqual({ race: conflict, defect: duplicateRun, retry: "Paused" });
});

test("failed schedule updates during resume and archive leave a missed occurrence paused", async () => {
  const violation = UniqueViolation.make({
    collection: "schedules",
    constraint: ONE_ATTACHED_PER_TEMPLATE,
  });
  const exit = await run(
    Effect.gen(function* () {
      const { id } = yield* create;
      const t = yield* Templates;
      const saved = yield* t.schedule(owner, id, monthly, 1);
      const view = yield* templateView(saved);
      if (view.schedule === null) return yield* Effect.die("Expected a schedule");
      const scheduleId = view.schedule.id;
      const r = yield* RecurringIssuance;
      yield* TestClock.setTime(Date.parse("2026-12-03T09:00:00Z"));
      yield* r.pauseMissed(job(scheduleId)(occurrence), scheduleId, occurrence);
      const before = yield* t.get(owner, id);
      const repo = yield* RecurringRepo;
      const broken = yield* makeTemplates.pipe(
        Effect.provideService(RecurringRepo, {
          ...repo,
          updateSchedule: () => Effect.fail(violation),
        }),
      );
      const resume = yield* Effect.exit(broken.resume(owner, id));
      const archive = yield* Effect.exit(broken.archive(owner, id));
      return {
        resume: defectOf(resume),
        archive: defectOf(archive),
        before,
        after: yield* t.get(owner, id),
      };
    }).pipe(Effect.provide(IdGeneratorTest)),
  );
  const { resume, archive, before, after } = ok(exit);
  expect(resume).toEqual(violation);
  expect(archive).toEqual(violation);
  expect(after).toEqual(before);
});
