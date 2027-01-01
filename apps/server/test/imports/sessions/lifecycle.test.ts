/** Access, permissions, files, expiry and replacement of import sessions (ADR 0019, I6, I7, I9). */
import { expect, test } from "bun:test";
import { ImportSessionJobs } from "@kvitbit/core";
import { StartedImportSessions } from "@kvitbit/core/testing";
import {
  importSelectionToStart,
  initialImportSelection,
  toggleImportCategory,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Ref from "effect/Ref";
import * as Str from "effect/String";
import { maintainImportSessions } from "../../../src/imports/sessions/maintain";
import { requireSessionMember } from "../../../src/imports/sessions/service";
import { DiagnosticSignalSink, DiagnosticSink } from "../../../src/logging/diagnostics";
import { encodeJson } from "../../../src/persistence/codec";
import {
  ACME,
  drain,
  invoices,
  issue,
  issueTags,
  runSessions,
  step,
  subject,
  subjects,
  world,
} from "./support";

const T = 30_000;
const BAD_DATE = invoices({ id: "10", number: "A-1", issuedOn: "2025-02-30" });

test(
  "I6: other members and other workspaces cannot tell a session from a missing one",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, sessions, caller, mate, stranger } = yield* world;
        const { id, revision } = yield* imported(ACME, BAD_DATE);
        const missing = yield* Effect.flip(
          sessions.view(caller, "01950000-0000-7000-8000-0000000000ff"),
        );
        expect(missing).toMatchObject({ _tag: "Forbidden", action: "import.run" });
        const refusal = yield* Effect.flip(sessions.view(caller, "nonsense"));
        expect(refusal).toEqual(missing);
        const skip = [{ _tag: "Skip", key: "document:10" }] as const;
        const file = { fileId: id, revision, file: ACME };
        for (const other of [yield* mate, yield* stranger]) {
          const answers = yield* Effect.all(
            [
              Effect.flip(sessions.view(other, id)),
              Effect.flip(sessions.check(other, id, skip)),
              Effect.flip(sessions.resolve(other, id, { revision, resolutions: skip })),
              Effect.flip(sessions.previewFile(other, id, file)),
              Effect.flip(sessions.replaceFile(other, id, file)),
              Effect.flip(sessions.abandon(other, id, revision)),
              Effect.flip(sessions.acknowledge(other, id)),
            ],
            { concurrency: 1 },
          );
          for (const answer of answers) expect(answer).toEqual(missing);
          const listed = yield* sessions.list(other);
          expect(listed).toEqual([]);
        }
        const listed2 = yield* sessions.list(caller);
        expect(Arr.map(listed2, (row) => row.id)).toEqual([id]);
        const client = { id: "client", kind: "mcp", name: "Agent" } as const;
        for (const limited of [
          { ...caller, scopes: [] },
          { ...caller, client },
        ]) {
          const limit = yield* Effect.flip(requireSessionMember(limited));
          expect(missing).toEqual(limit);
        }
      }),
    ),
  T,
);

test(
  "I6: a lost permission pauses the session, and its return resumes it",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, view, sessions, caller, setRole, count } = yield* world;
        const { id, revision } = yield* start([ACME, invoices({ id: "10", number: "A-1" })]);
        yield* setRole("accountant");
        yield* drain();
        const lost = { ...caller, role: "accountant" } as const;
        const paused = yield* sessions.view(lost, id);
        expect(paused).toMatchObject({ state: "paused", open: [], total: 2, settled: 0 });
        const contactsCount = yield* count("contacts");
        expect(contactsCount).toBe(0);
        const refused = yield* Effect.flip(
          sessions.resolve(lost, id, {
            revision,
            resolutions: [{ _tag: "Skip", key: "document:10" }],
          }),
        );
        expect(refused).toMatchObject({ _tag: "Forbidden" });
        // The member may still give up on it.
        yield* setRole("admin");
        const shown = yield* view(id);
        expect(shown.state).toBe("running");
        yield* drain();
        const shown2 = yield* view(id);
        expect(shown2).toMatchObject({ state: "completed", settled: 2 });
      }),
    ),
  T,
);

test(
  "I6: a member who left the workspace pauses the session",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, sql, count } = yield* world;
        yield* start([ACME]);
        yield* sql`delete from memberships`;
        yield* drain();
        const rows = yield* sql`select state from import_sessions`;
        expect(rows).toEqual([{ state: "paused" }]);
        const contactsCount = yield* count("contacts");
        expect(contactsCount).toBe(0);
      }),
    ),
  T,
);

test(
  "I7: files are sealed at rest, and every way of closing deletes them",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, sessions, caller, resolve, sql, count, age, view } = yield* world;
        const completed = yield* imported(ACME, BAD_DATE);
        const stored = yield* sql<{
          readonly sealed: string;
        }>`select sealed from import_session_files`;
        expect(stored.length).toBe(2);
        // The test box marks what it seals, with the data it is bound to.
        for (const { sealed } of stored)
          expect(sealed).toStartWith(`sealed:${caller.workspaceId}|import:${completed.id}:`);
        yield* resolve(completed.id, [{ _tag: "Skip", key: "document:10" }]);
        const sessionFilesCount = yield* count("import_session_files");
        expect(sessionFilesCount).toBe(0);

        const abandoned = yield* imported(ACME, BAD_DATE);
        const gone = yield* sessions.abandon(caller, abandoned.id, abandoned.revision);
        expect(gone).toMatchObject({
          state: "abandoned",
          notAdded: [{ outcome: "matched" }, { outcome: "not_imported", item: { number: "A-1" } }],
        });
        const sessionFilesCount2 = yield* count("import_session_files");
        expect(sessionFilesCount2).toBe(0);
        // Closing is final, and asking again changes nothing.
        const ended = yield* sessions.abandon(caller, abandoned.id, 0);
        expect(ended).toEqual(gone);

        const expired = yield* imported(ACME, BAD_DATE);
        yield* age(expired.id, 31);
        const listed = yield* sessions.list(caller);
        expect(listed).toMatchObject([{ id: expired.id, state: "expired" }]);
        const sessionFilesCount3 = yield* count("import_session_files");
        expect(sessionFilesCount3).toBe(0);
        const late = yield* Effect.flip(
          sessions.resolve(caller, expired.id, {
            revision: (yield* view(expired.id)).revision,
            resolutions: [{ _tag: "Skip", key: "document:10" }],
          }),
        );
        expect(late).toMatchObject({ _tag: "Conflict", reason: "illegal_transition" });
        yield* sessions.acknowledge(caller, expired.id);
        const seen = yield* sessions.list(caller);
        expect(seen).toEqual([]);
        // What the person decided or typed does not outlive the session.
        const kept = yield* sql`select key from import_session_items
 where edits is not null or decision is not null or issue is not null`;
        expect(kept).toEqual([]);
      }),
    ),
  T,
);

test(
  "I7: the daily upkeep expires, purges and restarts, and leaves working sessions open",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, start, sql, age, count, view } = yield* world;
        const waiting = yield* imported(ACME, BAD_DATE);
        yield* age(waiting.id, 29);
        yield* maintainImportSessions(sql);
        const shown = yield* view(waiting.id);
        expect(shown.state).toBe("review");
        const running = yield* start([subjects(subject({ id: "5", name: "Late" }))]);
        yield* age(running.id, 40);
        yield* age(waiting.id, 2);
        const wakes = yield* maintainImportSessions(sql);
        expect(Arr.map(wakes, ({ sessionId }) => sessionId)).toEqual([running.id]);
        const rows = yield* sql`select state from import_sessions order by created_at`;
        expect(rows).toEqual([{ state: "expired" }, { state: "running" }]);
        // The old wake was lost; it finds nothing to do, and the new one finishes the import.
        const stepped = yield* step();
        expect(stepped).toEqual({ _tag: "Done" });
        const jobs = yield* ImportSessionJobs;
        yield* Effect.forEach(wakes, jobs.start, { concurrency: 1, discard: true });
        yield* drain();
        const shown2 = yield* view(running.id);
        expect(shown2.state).toBe("completed");
        yield* age(waiting.id, 31);
        yield* maintainImportSessions(sql);
        const sessionsCount = yield* count("import_sessions");
        expect(sessionsCount).toBe(1);
        const items = yield* sql`select distinct session_id from import_session_items`;
        expect(items).toEqual([{ session_id: running.id }]);
      }),
    ),
  T,
);

test(
  "opening a silent session starts another worker",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, sql, view } = yield* world;
        const { id } = yield* start([ACME]);
        yield* view(id);
        const starts = StartedImportSessions.pipe(
          Effect.flatMap(Ref.get),
          Effect.map(Arr.map(({ wake }) => wake)),
        );
        const [first] = yield* starts;
        const startsNow = yield* starts;
        expect(startsNow).toHaveLength(1);
        yield* sql`update import_sessions set active_at=now()-interval '3 minutes'`;
        yield* view(id);
        yield* view(id);
        const startsNow2 = yield* starts;
        expect(startsNow2).toEqual([first ?? -1, (first ?? -1) + 1]);
        yield* drain();
        const shown = yield* view(id);
        expect(shown.state).toBe("completed");
      }),
    ),
  T,
);

test(
  "I9: starting twice answers with the first session, and other input under the key is refused",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, count } = yield* world;
        const first = yield* start([ACME], "key-1");
        yield* drain();
        const again = yield* start([ACME], "key-1");
        expect(again).toMatchObject({ id: first.id, state: "completed" });
        const other = yield* Effect.flip(
          start([subjects(subject({ id: "2", name: "Beta" }))], "key-1"),
        );
        expect(other).toMatchObject({ _tag: "Conflict", reason: "idempotency_mismatch" });
        const pair = yield* Effect.all([start([ACME], "key-2"), start([ACME], "key-2")], {
          concurrency: "unbounded",
        });
        expect(pair[0].id).toBe(pair[1].id);
        const sessionsCount = yield* count("import_sessions");
        expect(sessionsCount).toBe(2);
      }),
    ),
  T,
);

test(
  "I9: decisions apply together or not at all, and only at the revision the person saw",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, sessions, caller, view, sql, resolve } = yield* world;
        const held = yield* imported(
          ACME,
          invoices(
            { id: "10", number: "A-1", dueOn: "31.2.", issuedOn: "2025-02-30" },
            { id: "11", number: "A-2", issuedOn: "2025-02-30" },
            { id: "12", number: "A-3", issuedOn: "2025-02-31" },
          ),
        );
        expect(
          Arr.map(issue({ view: held, tag: "InvalidField" }).sameProblem, ({ key }) => key),
        ).toEqual(["document:11"]);
        const to = (key: string, value: string) =>
          ({ _tag: "Edit", key, edits: [{ field: "issuedOn", value }] }) as const;
        const mixed = [to("document:11", "2025-02-28"), to("document:12", "2025-13-01")];
        const rows = sql`select * from import_session_items order by key`;
        const before = yield* rows;
        const checked = yield* sessions.check(caller, held.id, mixed);
        expect(checked.results).toEqual([
          { key: "document:11", problem: null },
          { key: "document:12", problem: { field: "issuedOn", reason: "import.invalid_date" } },
        ]);
        const rejected = yield* Effect.flip(
          sessions.resolve(caller, held.id, { revision: held.revision, resolutions: mixed }),
        );
        expect(rejected).toMatchObject({
          _tag: "Invalid",
          issues: [{ path: ["issuedOn"], params: { reason: "import.invalid_date" } }],
        });
        const rowsNow = yield* rows;
        expect(rowsNow).toEqual(before);
        const stale = yield* Effect.flip(
          sessions.resolve(caller, held.id, {
            revision: held.revision - 1,
            resolutions: [to("document:11", "2025-02-28")],
          }),
        );
        expect(stale).toMatchObject({
          _tag: "Conflict",
          reason: "revision_changed",
          currentRevision: held.revision,
        });
        const both = yield* resolve(held.id, [
          to("document:11", "2025-02-28"),
          to("document:12", "2025-02-28"),
        ]);
        expect(both).toMatchObject({
          revision: held.revision + 1,
          counts: { document: { added: 2 } },
        });
        // The first invoice's other bad date is still there to correct.
        const next = yield* resolve(held.id, [to("document:10", "2025-02-28")]);
        expect(issue({ view: next, tag: "InvalidField" })).toMatchObject({
          field: "dueOn",
          sourceValue: "31.2.",
        });
        const shown = yield* view(held.id);
        expect(shown.state).toBe("review");
      }),
    ),
  T,
);

test(
  "a complete file replaces a cut one: saved rows stay and the missing ones are added",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, sessions, caller, view, sql, count } = yield* world;
        const whole = invoices(
          { id: "10", number: "A-1" },
          { id: "11", number: "A-2", issuedOn: "2025-02-30" },
          { id: "12", number: "A-3" },
        );
        const cut = {
          ...whole,
          content: Str.split("<id>12</id>")(whole.content)[0],
        };
        const held = yield* imported(ACME, cut);
        expect(issueTags(held)).toEqual(["UnreadableFile", "InvalidField"]);
        const broken = issue({ view: held, tag: "UnreadableFile" });
        expect(broken).toMatchObject({ fileName: "invoices.xml", reason: "incomplete" });
        expect(Arr.map(held.files, ({ status }) => status)).toEqual(["ok", "needs_replacement"]);
        expect(held.counts.document).toMatchObject({ added: 1, held: 1 });

        const at = { fileId: broken.fileId, revision: held.revision };
        const wrong = { ...at, file: subjects(subject({ id: "9", name: "Wrong" })) };
        const preview = yield* sessions.previewFile(caller, held.id, wrong);
        expect(preview).toMatchObject({
          problem: { reason: "wrong_contents", contents: "contacts" },
          ready: [],
        });
        const rows = sql`select s.revision,f.sealed from import_sessions s
 join import_session_files f on f.session_id=s.id order by f.position`;
        const before = yield* rows;
        const refused = yield* Effect.flip(sessions.replaceFile(caller, held.id, wrong));
        expect(refused).toMatchObject({ _tag: "Conflict", reason: "illegal_transition" });
        const rowsNow = yield* rows;
        expect(rowsNow).toEqual(before);

        const right = {
          ...at,
          file: invoices({ id: "10", number: "A-1" }, { id: "12", number: "A-3" }),
        };
        const fitting = yield* sessions.previewFile(caller, held.id, right);
        expect(fitting).toMatchObject({
          problem: null,
          ready: [{ number: "A-3" }],
          alreadyImported: [{ number: "A-1" }],
          onHold: [],
        });
        yield* sessions.replaceFile(caller, held.id, right);
        yield* drain();
        // Invoice 11 is not in the new file, so nothing is left to decide about it.
        const shown = yield* view(held.id);
        expect(shown).toMatchObject({
          state: "completed",
          total: 3,
          counts: { document: { total: 2, added: 2 } },
        });
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(2);
      }),
    ),
  T,
);

test(
  "a category turned off and on again still brings its payments with a replacement file",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { sessions, caller, view, count } = yield* world;
        const whole = invoices(
          { id: "10", number: "A-1" },
          { id: "11", number: "A-2", payments: [{ id: "7", on: "2025-05-20", amount: "1210" }] },
        );
        const cut = { ...whole, content: Str.split("<id>11</id>")(whole.content)[0] };
        const include = Fn.pipe(
          initialImportSelection,
          toggleImportCategory("documents"),
          toggleImportCategory("documents"),
          importSelectionToStart,
        );
        const { id } = yield* sessions.start(caller, {
          requestKey: SecureRandom.uuidV7Unsafe(),
          provider: "fakturoid",
          files: [ACME, cut],
          include,
        });
        yield* drain();
        const held = yield* view(id);
        expect(held.counts.payment.total).toBe(0);
        const { fileId } = issue({ view: held, tag: "UnreadableFile" });
        yield* sessions.replaceFile(caller, id, { fileId, revision: held.revision, file: whole });
        yield* drain();
        const shown = yield* view(id);
        expect(shown).toMatchObject({
          state: "completed",
          counts: { document: { added: 2 }, payment: { total: 1, added: 1 } },
        });
        const paymentsCount = yield* count("payments");
        expect(paymentsCount).toBe(1);
      }),
    ),
  T,
);

test(
  "a file nobody can read waits for another one or for the member to give up",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, sessions, caller } = yield* world;
        const held = yield* imported(ACME, { name: "photo.xml", content: "not an export" });
        expect(held).toMatchObject({
          state: "review",
          open: [{ _tag: "UnreadableFile", reason: "unrecognized", fileName: "photo.xml" }],
          counts: { contact: { added: 1 } },
        });
        const closed = yield* sessions.abandon(caller, held.id, held.revision);
        expect(closed).toMatchObject({ state: "abandoned", files: [], notAdded: [] });
      }),
    ),
  T,
);

test(
  "diagnostics describe a run without anything from the files",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { start, view, sql } = yield* world;
        const { id } = yield* start([
          subjects(subject({ id: "1", name: "Tajemství s.r.o.", ico: "25596641" })),
          invoices(
            { id: "10", number: "TAJNE-1" },
            { id: "11", number: "TAJNE-2", issuedOn: "2025-02-30" },
          ),
        ]);
        const seen = yield* Ref.make<ReadonlyArray<string>>([]);
        yield* drain().pipe(
          Effect.provideService(DiagnosticSink, {
            emit: (record) => Ref.update(seen, Arr.append(encodeJson(record))),
          }),
          Effect.provideService(DiagnosticSignalSink, {
            emit: (signal) => Ref.update(seen, Arr.append(encodeJson(signal))),
          }),
        );
        const held = yield* view(id);
        expect(issueTags(held)).toEqual(["InvalidField"]);
        const events = yield* Ref.get(seen);
        expect(Arr.some(events, Str.includes("attempt_"))).toBe(true);
        const journal = yield* sql`select * from import_events`;
        const attempts = yield* sql`select * from import_attempts`;
        const [evidence] = yield* sql`select public.import_diagnostics(${id}) as evidence`;
        expect(evidence).toMatchObject({
          evidence: { sessionId: id, state: "completed", provider: "fakturoid" },
        });
        const text = encodeJson([events, journal, attempts, evidence]);
        for (const secret of ["Tajemství", "TAJNE", "25596641", "2025-02-30"])
          expect(text).not.toContain(secret);
      }),
    ),
  T,
);
