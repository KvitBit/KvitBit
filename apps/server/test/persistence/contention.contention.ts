/**
 * Row-lock, counter, request-log, and deadlock contention against a real Postgres over
 * `CoreStoreSql` and the SQL repositories (PGlite is single-connection and cannot observe lock
 * waits; core-ports.md section 10). CI's pg-contention job runs `*.contention.ts` with
 * `KVITBIT_CONTENTION_PG_URL`; locally set `KVITBIT_CONTENTION_PG_URL`, `KVITBIT_TEST_PG_URL`,
 * or `DATABASE_URL` to a server whose role may create databases.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PgClient } from "@effect/sql-pg";
import { migrationsFolder } from "@kvitbit/adapters/testing";
import { NumberingSeriesRepo, WorkspacesRepo } from "@kvitbit/core";
import { CoreStore } from "@kvitbit/core/ports";
import {
  DocumentId,
  type NumberingSeriesId,
  RequestKey,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { readMigrationFiles } from "drizzle-orm/migrator";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { CoreStoreSql } from "../../src/persistence/CoreStoreSql";
import { NumberingSeriesRepoSql } from "../../src/persistence/repos/numbering";
import { WorkspacesRepoSql } from "../../src/persistence/repos/workspaces";
import { seedWorkspace } from "./support";

const adminUrl = Config.Redacted("KVITBIT_CONTENTION_PG_URL").pipe(
  Config.orElse(() => Config.Redacted("KVITBIT_TEST_PG_URL")),
  Config.orElse(() => Config.Redacted("DATABASE_URL")),
  Config.option,
  Effect.runSync,
  Option.getOrUndefined,
);

const formatNumber = (counter: number) => `C${Str.padStart(4, "0")(String(counter))}`;

const seedDocument = (workspaceId: WorkspaceId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const contactId = SecureRandom.uuidV7Unsafe();
    const documentId = DocumentId.make(SecureRandom.uuidV7Unsafe());
    yield* sql`insert into contacts (id, workspace_id, name, country)
      values (${contactId}, ${workspaceId}, 'Contention Contact', 'CZ')`;
    yield* sql`insert into documents (id, workspace_id, kind, contact_id, currency, language, payment_method)
      values (${documentId}, ${workspaceId}, 'invoice', ${contactId}, 'CZK', 'cs', 'bank_transfer')`;
    return documentId;
  });

const allocateFromCoreStore = (
  workspaceId: WorkspaceId,
  seriesId: NumberingSeriesId,
  documentId: DocumentId,
) =>
  Effect.gen(function* () {
    const store = yield* CoreStore;
    const seriesRepo = yield* NumberingSeriesRepo;
    const series = yield* seriesRepo.lock(workspaceId, seriesId);
    const key = { workspaceId, seriesId, period: "2026" };
    const start = yield* store.counters.lock(key);
    for (let attempt = 0; attempt < 100; attempt++) {
      const counter = start + attempt;
      const number = formatNumber(counter);
      const reserved = yield* store.reservations.tryReserve({
        workspaceId,
        kind: series.kind,
        number,
        seriesId,
        documentId,
      });
      if (reserved) {
        yield* store.counters.set(key, counter + 1);
        return { number, counter };
      }
    }
    return yield* Effect.die(new Error("exhausted contention test numbers"));
  });

describe.skipIf(adminUrl === undefined)("SQL persistence contention on Postgres", () => {
  const dbName = `kvitbit_sql_contention_${Str.replaceAll("-", "")(SecureRandom.uuidV7Unsafe())}`;
  const fallbackUrl = adminUrl ?? Redacted.make("postgres://localhost");
  const testUrl = new URL(Redacted.value(fallbackUrl));
  testUrl.pathname = `/${dbName}`;

  const onAdmin = (statement: string) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe(statement);
    }).pipe(Effect.provide(PgClient.layer({ url: fallbackUrl, maxConnections: 1 })));

  const runtime = ManagedRuntime.make(
    Layer.mergeAll(CoreStoreSql, NumberingSeriesRepoSql, WorkspacesRepoSql).pipe(
      Layer.provideMerge(
        PgClient.layer({ url: Redacted.make(testUrl.toString()), maxConnections: 6 }),
      ),
    ),
  );

  const migrate = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const migration of readMigrationFiles({ migrationsFolder })) {
      for (const statement of migration.sql) yield* sql.unsafe(statement);
    }
  });

  beforeAll(
    () =>
      onAdmin(`create database "${dbName}"`).pipe(
        Effect.andThen(Effect.promise(() => runtime.runPromise(migrate))),
        Effect.runPromise,
      ),
    60_000,
  );

  afterAll(() =>
    Effect.promise(() => runtime.dispose()).pipe(
      Effect.andThen(onAdmin(`drop database if exists "${dbName}" with (force)`)),
      Effect.runPromise,
    ),
  );

  test(
    "a second issuer waits on the counter lock and gets the next number",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const store = yield* CoreStore;
          const { workspaceId, seriesId } = yield* seedWorkspace;
          const firstDoc = yield* seedDocument(workspaceId);
          const secondDoc = yield* seedDocument(workspaceId);
          const locked = yield* Deferred.make<void>();
          const firstWriter = yield* store
            .transaction(
              allocateFromCoreStore(workspaceId, seriesId, firstDoc).pipe(
                Effect.tap(() => Deferred.succeed(locked, undefined)),
                Effect.tap(() => Effect.sleep("200 millis")),
              ),
            )
            .pipe(Effect.forkChild);
          yield* Deferred.await(locked);
          const secondWriter = yield* store.transaction(
            allocateFromCoreStore(workspaceId, seriesId, secondDoc),
          );
          return [yield* Fiber.join(firstWriter), secondWriter] as const;
        }).pipe(
          Effect.scoped,
          Effect.tap(([first, second]) =>
            Effect.sync(() => {
              expect([first.number, second.number]).toEqual(["C0001", "C0002"]);
            }),
          ),
        ),
      ),
    30_000,
  );

  test(
    "of two writers holding the same revision, the second gets Conflict(revision_changed)",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const store = yield* CoreStore;
          const seriesRepo = yield* NumberingSeriesRepo;
          const { workspaceId, seriesId } = yield* seedWorkspace;
          const initial = yield* seriesRepo.get(workspaceId, seriesId);
          const locked = yield* Deferred.make<void>();
          const firstWriter = yield* store
            .transaction(
              seriesRepo.lock(workspaceId, seriesId).pipe(
                Effect.tap(() => Deferred.succeed(locked, undefined)),
                Effect.tap(() => Effect.sleep("200 millis")),
                Effect.andThen((row) => seriesRepo.update({ ...row, name: "A" }, 1)),
              ),
            )
            .pipe(Effect.forkChild);
          yield* Deferred.await(locked);
          const secondWriter = yield* store
            .transaction(seriesRepo.update({ ...initial, name: "B" }, 1))
            .pipe(Effect.flip);
          return [yield* Fiber.join(firstWriter), secondWriter] as const;
        }).pipe(
          Effect.scoped,
          Effect.tap(([first, second]) =>
            Effect.sync(() => {
              expect(first).toMatchObject({ name: "A", revision: 2 });
              expect(second).toMatchObject({
                _tag: "Conflict",
                reason: "revision_changed",
                currentRevision: 2,
              });
            }),
          ),
        ),
      ),
    30_000,
  );

  test(
    "a second issuer waiting on a counter lock that rolls back gets the same number",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const store = yield* CoreStore;
          const { workspaceId, seriesId } = yield* seedWorkspace;
          const firstDoc = yield* seedDocument(workspaceId);
          const secondDoc = yield* seedDocument(workspaceId);
          const locked = yield* Deferred.make<void>();
          const first = yield* store
            .transaction(
              allocateFromCoreStore(workspaceId, seriesId, firstDoc).pipe(
                Effect.tap(() => Deferred.succeed(locked, undefined)),
                Effect.tap(() => Effect.sleep("200 millis")),
                Effect.andThen(Effect.fail("issue failed" as const)),
              ),
            )
            .pipe(Effect.flip, Effect.forkChild);
          yield* Deferred.await(locked);
          const secondWriter = yield* store.transaction(
            allocateFromCoreStore(workspaceId, seriesId, secondDoc),
          );
          const failure = yield* Fiber.join(first);
          return { failure, secondWriter };
        }).pipe(
          Effect.scoped,
          Effect.tap(({ failure, secondWriter }) =>
            Effect.sync(() => {
              expect(failure).toBe("issue failed");
              expect(secondWriter).toMatchObject({ number: "C0001", counter: 1 });
            }),
          ),
        ),
      ),
    30_000,
  );

  test(
    "a series pattern change waits for an open allocation",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const store = yield* CoreStore;
          const seriesRepo = yield* NumberingSeriesRepo;
          const { workspaceId, seriesId } = yield* seedWorkspace;
          const docId = yield* seedDocument(workspaceId);
          const initial = yield* seriesRepo.get(workspaceId, seriesId);
          const events: Array<string> = [];
          const allocated = yield* Deferred.make<void>();
          const first = yield* store
            .transaction(
              allocateFromCoreStore(workspaceId, seriesId, docId).pipe(
                Effect.tap(() => Deferred.succeed(allocated, undefined)),
                Effect.tap(() => Effect.sleep("300 millis")),
                Effect.tap(() => Effect.sync(() => events.push("allocation commits"))),
              ),
            )
            .pipe(Effect.forkChild);
          yield* Deferred.await(allocated);
          yield* store.transaction(seriesRepo.update({ ...initial, pattern: "X{NNNN}" }, 1));
          events.push("pattern updated");
          yield* Fiber.join(first);
          return events;
        }).pipe(
          Effect.scoped,
          Effect.tap((order) =>
            Effect.sync(() => {
              expect(order).toEqual(["allocation commits", "pattern updated"]);
            }),
          ),
        ),
      ),
    30_000,
  );

  const key = RequestKey.make("k");
  const now = "2026-11-23T10:00:00.000Z";
  const expiresAt = "2026-11-24T10:00:00.000Z";

  const concurrentClaim = (ownerCommits: boolean) =>
    Effect.gen(function* () {
      const store = yield* CoreStore;
      const { workspaceId } = yield* seedWorkspace;
      const scope = { _tag: "Workspace" as const, workspaceId };
      const claimed = yield* Deferred.make<void>();
      const first = yield* store
        .transaction(
          store.requestLog.claim(scope, key, now).pipe(
            Effect.tap(() => Deferred.succeed(claimed, undefined)),
            Effect.tap(() => Effect.sleep("200 millis")),
            Effect.tap(() =>
              store.requestLog.complete({
                scope,
                key,
                method: "Documents.issue",
                fingerprint: "h",
                result: { id: "first" },
                createdAt: now,
                expiresAt,
              }),
            ),
            Effect.andThen(ownerCommits ? Effect.void : Effect.fail("owner failed" as const)),
          ),
        )
        .pipe(Effect.exit, Effect.forkChild);
      yield* Deferred.await(claimed);
      const second = yield* store.transaction(store.requestLog.claim(scope, key, now));
      yield* Fiber.join(first);
      return second;
    }).pipe(Effect.scoped);

  test(
    "a concurrent claim of the same key waits for the owner and sees its entry",
    () =>
      runtime.runPromise(
        concurrentClaim(true).pipe(
          Effect.tap((outcome) =>
            Effect.sync(() => {
              expect(outcome).toMatchObject({
                _tag: "Existing",
                entry: { method: "Documents.issue", fingerprint: "h", result: { id: "first" } },
              });
            }),
          ),
        ),
      ),
    30_000,
  );

  test(
    "a concurrent claim takes the key when the owner rolls back",
    () =>
      runtime.runPromise(
        concurrentClaim(false).pipe(
          Effect.tap((outcome) =>
            Effect.sync(() => {
              expect(outcome).toEqual({ _tag: "Claimed" });
            }),
          ),
        ),
      ),
    30_000,
  );

  test(
    "CoreStore.transaction recovers both sides of a deadlock",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const store = yield* CoreStore;
          const workspaces = yield* WorkspacesRepo;
          const a = yield* seedWorkspace;
          const b = yield* seedWorkspace;
          const bothLocked = yield* Deferred.make<void>();
          let locks = 0;
          const lockThen = (first: typeof a, second: typeof a, name: string) =>
            store.transaction(
              Effect.gen(function* () {
                yield* workspaces.lockWorkspace(first.workspaceId);
                locks += 1;
                if (locks === 2) yield* Deferred.succeed(bothLocked, undefined);
                yield* Deferred.await(bothLocked).pipe(Effect.timeout("2 seconds"), Effect.ignore);
                const row = yield* workspaces.lockWorkspace(second.workspaceId);
                return yield* workspaces.updateWorkspace({ ...row, name }, row.revision);
              }),
            );
          const rows = yield* Effect.all([lockThen(a, b, "from-a"), lockThen(b, a, "from-b")], {
            concurrency: 2,
          });
          return { rows, locks };
        }).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              expect(Arr.map(result.rows, (row) => row.name).sort()).toEqual(["from-a", "from-b"]);
              // Two first attempts plus at least one rerun of the deadlock victim's body.
              expect(result.locks).toBeGreaterThanOrEqual(3);
            }),
          ),
        ),
      ),
    30_000,
  );
});
