/** Lost workers, competing workers and abandoning while a save is in flight (ADR 0019, I1, I5, I8). */
import { expect, test } from "bun:test";
import { Contacts, Documents, Unavailable } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { type ImportLeaseWake, ImportLeaseWakeups } from "../../../src/imports/reconciliation";
import { ACME, drain, invoices, runSessions, step, world } from "./support";

const T = 30_000;
const SOURCE = [ACME, invoices({ id: "10", number: "A-1" }, { id: "11", number: "A-2" })] as const;

/**
 * A worker that stops responding around the first invoice's save. `release` lets it go on, as a
 * worker does that was only cut off from the database for a while.
 */
const hangingWorker = Effect.fn("test.hangingWorker")(function* (at: "before" | "after") {
  const reached = yield* Deferred.make<void>();
  const gate = yield* Deferred.make<void>();
  const documents = yield* Documents;
  const hang = Deferred.done(reached, Exit.void).pipe(Effect.andThen(Deferred.await(gate)));
  const fiber = yield* step().pipe(
    Effect.provideService(Documents, {
      ...documents,
      importHistorical: (caller, input, options) =>
        at === "before"
          ? Effect.andThen(hang, documents.importHistorical(caller, input, options))
          : Effect.tap(documents.importHistorical(caller, input, options), () => hang),
    }),
    Effect.exit,
    Effect.forkChild,
  );
  yield* Deferred.await(reached);
  return {
    release: Deferred.done(gate, Exit.void).pipe(Effect.andThen(Fiber.join(fiber))),
  };
});

test(
  "every run arms a durable wake at its own lease, so a lost worker is reported unread",
  () => {
    const wakes: Array<ImportLeaseWake> = [];
    return runSessions(
      Effect.gen(function* () {
        const { start, sql, caller } = yield* world;
        yield* start(SOURCE);
        yield* hangingWorker("before");
        const [run] = yield* sql<{ readonly id: string }>`select id from import_attempts`;
        expect(wakes).toEqual([
          { workspaceId: caller.workspaceId, attemptId: run?.id ?? "", dueAt: expect.any(String) },
        ]);
        // The lease follows the database clock, so the distance is measured there.
        const [due] = yield* sql<{ readonly seconds: number }>`select
 extract(epoch from ${wakes[0]?.dueAt ?? ""}::timestamptz-clock_timestamp())::float8 as seconds`;
        expect(due?.seconds).toBeGreaterThan(4 * 60);
        expect(due?.seconds).toBeLessThanOrEqual(5 * 60);
      }).pipe(
        Effect.provideService(ImportLeaseWakeups, {
          schedule: (wake) =>
            Effect.sync(() => {
              wakes.push(wake);
            }),
        }),
      ),
    );
  },
  T,
);

for (const at of ["before", "after"] as const)
  test(
    `I5: a worker lost ${at} the commit is settled from proof once its lease ends`,
    () =>
      runSessions(
        Effect.gen(function* () {
          const { start, view, count, lapse, sessions, caller } = yield* world;
          const { id } = yield* start(SOURCE);
          const lost = yield* hangingWorker(at);
          const saved = at === "after" ? 1 : 0;
          const documentsCount = yield* count("documents");
          expect(documentsCount).toBe(saved);

          // A second worker may not write while the lease holds, however long it is silent.
          const first = yield* step();
          expect(first).toMatchObject({ _tag: "Wait", seconds: 3 });
          if (first._tag !== "Wait") return;
          const shown = yield* view(id);
          expect(shown.state).toBe("running");
          const second = yield* step(first.lease);
          expect(second._tag === "Wait" && second.seconds > 60).toBe(true);
          const checking = yield* view(id);
          expect(checking).toMatchObject({
            state: "checking",
            checking: { item: { key: "document:10", number: "A-1" }, document: null },
          });
          // Decisions wait for nothing: the session stays readable and its revision does not move.
          const nothing = yield* Effect.flip(
            sessions.resolve(caller, id, {
              revision: checking.revision,
              resolutions: [{ _tag: "Skip", key: "document:10" }],
            }),
          );
          expect(nothing).toMatchObject({ _tag: "Conflict", reason: "illegal_transition" });
          const documentsCount2 = yield* count("documents");
          expect(documentsCount2).toBe(saved);

          yield* lapse;
          yield* drain();
          const done = yield* view(id);
          expect(done).toMatchObject({
            state: "completed",
            checking: null,
            counts: { document: { added: 2 } },
          });
          const documentsCount3 = yield* count("documents");
          expect(documentsCount3).toBe(2);

          const late = yield* lost.release;
          expect(Exit.isFailure(late)).toBe(true);
          const documentsCount4 = yield* count("documents");
          expect(documentsCount4).toBe(2);
          const shown2 = yield* view(id);
          expect(shown2).toEqual(done);
        }),
      ),
    T,
  );

test(
  "two workers never write the same session at once",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, view, count, sql } = yield* world;
        const { id } = yield* start(SOURCE);
        const both = yield* Effect.all([step(), step(), step()], { concurrency: "unbounded" });
        expect(Arr.filter(both, ({ _tag }) => _tag === "Wait").length).toBeGreaterThan(0);
        yield* drain();
        const shown = yield* view(id);
        expect(shown).toMatchObject({
          state: "completed",
          counts: { contact: { added: 1 }, document: { added: 2 } },
        });
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(2);
        const running = yield* sql`select id from import_attempts where state='running'`;
        expect(running).toEqual([]);
      }),
    ),
  T,
);

for (const at of ["before", "after"] as const)
  test(
    `I8: abandoning settles a save cut off ${at} its commit, then closes`,
    () =>
      runSessions(
        Effect.gen(function* () {
          const { start, view, count, lapse, sessions, caller } = yield* world;
          const { id, revision } = yield* start(SOURCE);
          const lost = yield* hangingWorker(at);
          const abandoning = yield* sessions.abandon(caller, id, revision);
          expect(abandoning.state).toBe("abandoning");
          const stepped = yield* step();
          expect(stepped).toMatchObject({ _tag: "Wait" });
          const sessionFilesCount = yield* count("import_session_files");
          expect(sessionFilesCount).toBe(2);
          yield* lapse;
          yield* drain();
          const added = at === "after" ? 1 : 0;
          const closed = yield* view(id);
          expect(closed).toMatchObject({
            state: "abandoned",
            open: [],
            files: [],
            counts: { contact: { added: 1 }, document: { added, notImported: 2 - added } },
          });
          expect(Arr.map(closed.notAdded, ({ outcome }) => outcome)).toEqual(
            at === "after" ? ["not_imported"] : ["not_imported", "not_imported"],
          );
          const sessionFilesCount2 = yield* count("import_session_files");
          expect(sessionFilesCount2).toBe(0);
          yield* lost.release;
          const documentsCount = yield* count("documents");
          expect(documentsCount).toBe(added);
          const shown = yield* view(id);
          expect(shown).toEqual(closed);
        }),
      ),
    T,
  );

test(
  "I8: a live worker stops at the next item once the member abandons",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, view, count, sessions, caller } = yield* world;
        const { id, revision } = yield* start(SOURCE);
        const worker = yield* hangingWorker("before");
        yield* sessions.abandon(caller, id, revision);
        yield* worker.release;
        yield* drain();
        const shown = yield* view(id);
        expect(shown).toMatchObject({
          state: "abandoned",
          counts: { document: { added: 1, notImported: 1 } },
        });
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(1);
      }),
    ),
  T,
);

test(
  "I1: an unreachable dependency leaves its item pending while the others go on",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, view, count } = yield* world;
        const { id } = yield* start(SOURCE);
        const documents = yield* Documents;
        const failed = yield* step().pipe(
          Effect.provideService(Documents, {
            ...documents,
            importHistorical: (caller, input, options) =>
              input.number === "A-1"
                ? Unavailable.make({ dependency: "exchange_rates" })
                : documents.importHistorical(caller, input, options),
          }),
          Effect.flip,
        );
        expect(failed).toMatchObject({ _tag: "Unavailable", dependency: "exchange_rates" });
        const shown = yield* view(id);
        expect(shown).toMatchObject({
          state: "running",
          counts: { document: { added: 1, waiting: 1 } },
        });
        yield* drain();
        const shown2 = yield* view(id);
        expect(shown2.state).toBe("completed");
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(2);
      }),
    ),
  T,
);

test(
  "a defect in one item holds it, and the rest is saved",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, view } = yield* world;
        const { id } = yield* start(SOURCE);
        const contacts = yield* Contacts;
        const documents = yield* Documents;
        yield* drain().pipe(
          Effect.provideService(Contacts, contacts),
          Effect.provideService(Documents, {
            ...documents,
            importHistorical: (caller, input, options) =>
              input.number === "A-1"
                ? Effect.die("unexpected")
                : documents.importHistorical(caller, input, options),
          }),
        );
        const shown = yield* view(id);
        expect(shown).toMatchObject({
          state: "review",
          open: [{ _tag: "Unsupported", item: { key: "document:10" }, reason: "import.failed" }],
          counts: { document: { added: 1, held: 1 } },
        });
      }),
    ),
  T,
);
