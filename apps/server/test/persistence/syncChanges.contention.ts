/**
 * The change log under concurrent commits on a real Postgres (core-ports rule S8; PGlite is one
 * connection). CI's pg-contention job runs `*.contention.ts` with KVITBIT_CONTENTION_PG_URL;
 * locally set it or KVITBIT_TEST_PG_URL to a server whose role may create databases. It creates
 * a throwaway database, applies packages/db/drizzle, and drops it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PgClient } from "@effect/sql-pg";
import { migrationsFolder } from "@kvitbit/adapters/testing";
import { CoreStore } from "@kvitbit/core/ports";
import type { SyncCollection } from "@kvitbit/domain/contract";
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
import * as Order from "effect/Order";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { CoreStoreSql } from "../../src/persistence/CoreStoreSql";
import { pgSyncBroadcaster, SyncBroadcaster } from "../../src/runtime/syncBroadcaster";
import { seedWorkspace } from "./support";

const ALL: ReadonlyArray<SyncCollection> = ["contacts", "priceListItems", "expenses", "documents"];

const adminUrl = Config.Redacted("KVITBIT_CONTENTION_PG_URL").pipe(
  Config.orElse(() => Config.Redacted("KVITBIT_TEST_PG_URL")),
  Config.option,
  Effect.runSync,
  Option.getOrUndefined,
);

const insertContact = (workspaceId: string, name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const id = SecureRandom.uuidV7Unsafe();
    yield* sql`insert into contacts (id, workspace_id, name, country)
      values (${id}, ${workspaceId}, ${name}, 'CZ')`;
    return id;
  });

const seqOf = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ seq: number }>`select seq::int as seq from sync_changes
      where entity_id = ${id} order by seq`;
    return Arr.map(rows, (row) => row.seq);
  });

const lockWaitCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ n: number }>`select count(*)::int as n from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'`;
  return rows[0]?.n ?? 0;
});

/** Waits until one more backend of this database waits on a heavyweight lock than `before`. */
const oneMoreLockWaiter = (before: number) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 250; attempt++) {
      if ((yield* lockWaitCount) > before) return;
      yield* Effect.sleep("20 millis");
    }
    return yield* Effect.die(new Error("no new lock waiter"));
  });

describe.skipIf(adminUrl === undefined)("change log on Postgres", () => {
  const dbName = `kvitbit_sync_test_${Str.replaceAll("-", "")(SecureRandom.uuidV7Unsafe())}`;
  const testUrl = new URL(Redacted.value(adminUrl ?? Redacted.make("postgres://localhost")));
  testUrl.pathname = `/${dbName}`;
  const onAdmin = (statement: string) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe(statement);
    }).pipe(
      Effect.provide(
        PgClient.layer({
          url: adminUrl ?? Redacted.make("postgres://localhost"),
          maxConnections: 1,
        }),
      ),
    );
  const runtime = ManagedRuntime.make(
    CoreStoreSql.pipe(
      Layer.provideMerge(
        PgClient.layer({ url: Redacted.make(testUrl.toString()), maxConnections: 12 }),
      ),
    ),
  );
  const migrate = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const migration of readMigrationFiles({ migrationsFolder })) {
      for (const statement of migration.sql) yield* sql.unsafe(statement);
    }
  });

  // The runtime connects to the new database, so it first runs after `create database`.
  beforeAll(
    () =>
      Effect.runPromise(
        Effect.andThen(
          onAdmin(`create database "${dbName}"`),
          Effect.promise(() => runtime.runPromise(migrate)),
        ),
      ),
    60_000,
  );

  afterAll(() =>
    Effect.runPromise(
      Effect.andThen(
        Effect.promise(() => runtime.dispose()),
        onAdmin(`drop database if exists "${dbName}" with (force)`),
      ),
    ),
  );

  test(
    "one direct listener fans out cross-connection commits and catches up after disconnect",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const { workspaceId } = yield* seedWorkspace;
          const broadcaster = yield* SyncBroadcaster;
          const listeners = sql<{ pid: number }>`select pid from pg_stat_activity
        where datname = current_database() and application_name = 'kvitbit-sync'`;
          const initial = yield* listeners;
          expect(initial).toHaveLength(0);
          const a = yield* broadcaster.subscribe(workspaceId);
          const b = yield* broadcaster.subscribe(workspaceId);
          const other = yield* broadcaster.subscribe("another-workspace");
          const sessions = yield* listeners;
          expect(sessions).toHaveLength(1);
          yield* sql.withTransaction(
            Effect.all(
              [insertContact(workspaceId, "first"), insertContact(workspaceId, "second")],
              { concurrency: 1 },
            ),
          );
          yield* Queue.take(a.changes);
          yield* Queue.take(b.changes);
          const store = yield* CoreStore;
          const watermark = yield* store.changes.watermark(workspaceId, ALL);
          const unrelated = yield* Queue.size(other.changes);
          expect(watermark).toBe(2);
          expect(unrelated).toBe(0);
          yield* sql`select pg_terminate_backend(${sessions[0]?.pid ?? 0})`;
          yield* Queue.take(other.changes);
          yield* Queue.take(a.changes);
          yield* Queue.take(b.changes);
          yield* insertContact(workspaceId, "after reconnect");
          yield* Queue.take(a.changes);
        }).pipe(
          Effect.scoped,
          Effect.provide(pgSyncBroadcaster(Redacted.make(testUrl.toString()))),
        ),
      ),
    30_000,
  );

  test(
    "seq follows commit order, not start order",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const { workspaceId } = yield* seedWorkspace;
          const written = yield* Deferred.make<string>();
          const release = yield* Deferred.make<void>();
          const first = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const id = yield* insertContact(workspaceId, "started first");
                yield* Deferred.succeed(written, id);
                yield* Deferred.await(release);
                return id;
              }),
            )
            .pipe(Effect.forkChild);
          const firstId = yield* Deferred.await(written);
          const secondId = yield* sql.withTransaction(insertContact(workspaceId, "started second"));
          const beforeFirstCommit = yield* seqOf(firstId);
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(first);
          return {
            beforeFirstCommit,
            first: yield* seqOf(firstId),
            second: yield* seqOf(secondId),
          };
        }).pipe(
          Effect.scoped,
          Effect.tap((result) =>
            Effect.sync(() => {
              expect(result).toEqual({ beforeFirstCommit: [], first: [2], second: [1] });
            }),
          ),
        ),
      ),
    30_000,
  );

  test(
    "a commit waits on the watermark lock and takes the next seq after its holder",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const store = yield* CoreStore;
          const { workspaceId } = yield* seedWorkspace;
          yield* insertContact(workspaceId, "creates the watermark row");
          const held = yield* Deferred.make<string>();
          const release = yield* Deferred.make<void>();
          // Stands in for a long COMMIT: the holder locks the watermark row before committing.
          const holder = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const id = yield* insertContact(workspaceId, "holder");
                yield* sql`select seq from sync_watermarks where workspace_id = ${workspaceId}
                for update`;
                yield* Deferred.succeed(held, id);
                yield* Deferred.await(release);
                return id;
              }),
            )
            .pipe(Effect.forkChild);
          const holderId = yield* Deferred.await(held);
          const waitersBefore = yield* lockWaitCount;
          const waiter = yield* sql
            .withTransaction(insertContact(workspaceId, "waiter"))
            .pipe(Effect.forkChild);
          yield* oneMoreLockWaiter(waitersBefore);
          const watermarkWhileBlocked = yield* store.changes.watermark(workspaceId, ALL);
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(holder);
          const waiterId = yield* Fiber.join(waiter);
          return {
            watermarkWhileBlocked,
            holder: yield* seqOf(holderId),
            waiter: yield* seqOf(waiterId),
          };
        }).pipe(
          Effect.scoped,
          Effect.tap((result) =>
            Effect.sync(() => {
              expect(result).toEqual({ watermarkWhileBlocked: 1, holder: [2], waiter: [3] });
            }),
          ),
        ),
      ),
    30_000,
  );

  test(
    "an entry reads the entity after every earlier commit, not before its lock",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const { workspaceId, seriesId } = yield* seedWorkspace;
          const contact = yield* insertContact(workspaceId, "contact");
          const updated = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          // Bumps the contact and holds the watermark lock, standing in for its own COMMIT.
          const bump = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`update contacts set revision = revision + 1 where id = ${contact}`;
                yield* sql`select seq from sync_watermarks where workspace_id = ${workspaceId}
                for update`;
                yield* Deferred.succeed(updated, undefined);
                yield* Deferred.await(release);
              }),
            )
            .pipe(Effect.forkChild);
          yield* Deferred.await(updated);
          const waitersBefore = yield* lockWaitCount;
          // A child-only write to the same contact commits while the bump is uncommitted.
          const child = yield* sql
            .withTransaction(
              sql`insert into contact_preferred_series (workspace_id, contact_id, kind, series_id)
              values (${workspaceId}, ${contact}, 'invoice', ${seriesId})`,
            )
            .pipe(Effect.forkChild);
          yield* oneMoreLockWaiter(waitersBefore);
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(bump);
          yield* Fiber.join(child);
          return yield* sql<{ entry: string }>`select seq || ':' || revision as entry
          from sync_changes where entity_id = ${contact} order by seq`;
        }).pipe(
          Effect.scoped,
          Effect.tap((result) =>
            Effect.sync(() => {
              // Insert, the bump, then the child write with the bumped revision.
              expect(Arr.map(result, (row) => row.entry)).toEqual(["1:1", "2:2", "3:2"]);
            }),
          ),
        ),
      ),
    30_000,
  );

  test(
    "an entity row lock taken before the watermark lock does not deadlock",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const { workspaceId } = yield* seedWorkspace;
          const shared = yield* insertContact(workspaceId, "shared");
          const other = yield* insertContact(workspaceId, "other");
          const locked = yield* Deferred.make<void>();
          const proceed = yield* Deferred.make<void>();
          // Holds the shared row lock, then writes another entity and commits.
          const lockFirst = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`select id from contacts where id = ${shared} for update`;
                yield* Deferred.succeed(locked, undefined);
                yield* Deferred.await(proceed);
                return yield* insertContact(workspaceId, "after the row lock");
              }),
            )
            .pipe(Effect.forkChild);
          yield* Deferred.await(locked);
          const waitersBefore = yield* lockWaitCount;
          // Writes one entity, then waits on the shared row held above.
          const waitOnRow = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`update contacts set name = 'other 2' where id = ${other}`;
                yield* sql`update contacts set name = 'shared 2' where id = ${shared}`;
              }),
            )
            .pipe(Effect.forkChild);
          yield* oneMoreLockWaiter(waitersBefore);
          yield* Deferred.succeed(proceed, undefined);
          const inserted = yield* Fiber.join(lockFirst);
          yield* Fiber.join(waitOnRow);
          return {
            inserted: yield* seqOf(inserted),
            other: yield* seqOf(other),
            shared: yield* seqOf(shared),
          };
        }).pipe(
          Effect.scoped,
          Effect.tap((result) =>
            Effect.sync(() => {
              // The row waiter commits last; order within one transaction is unspecified.
              expect(result.inserted).toEqual([3]);
              expect([result.other[0], result.shared[0]]).toEqual([2, 1]);
              expect(Arr.sort([result.other[1] ?? 0, result.shared[1] ?? 0], Order.Number)).toEqual(
                [4, 5],
              );
            }),
          ),
        ),
      ),
    30_000,
  );

  test("concurrent writers: every read up to the watermark is gap-free", () => {
    const writers = 8;
    const transactionsPerWriter = 25;
    return runtime.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* CoreStore;
        const { workspaceId } = yield* seedWorkspace;
        const shared = yield* insertContact(workspaceId, "shared");
        const done = yield* Deferred.make<void>();
        const writer = (w: number) =>
          Effect.gen(function* () {
            for (let t = 0; t < transactionsPerWriter; t++) {
              yield* sql.withTransaction(
                Effect.gen(function* () {
                  yield* insertContact(workspaceId, `w${w}-t${t}`);
                  yield* sql`select pg_sleep(random() * 0.004)`;
                  yield* sql`update contacts set name = ${`w${w}-t${t}`} where id = ${shared}`;
                }),
              );
            }
          });
        const reader = Effect.gen(function* () {
          let reads = 0;
          let gaps = 0;
          let maxSeen = 0;
          const samples: Array<unknown> = [];
          while (!(yield* Deferred.isDone(done))) {
            const watermark = yield* store.changes.watermark(workspaceId, ALL);
            const entries = yield* store.changes.read(workspaceId, {
              after: 0,
              upTo: watermark,
              collections: ALL,
              limit: 100_000,
            });
            const seqs = Arr.map(entries, (entry) => entry.seq);
            const dense = Arr.every(seqs, (seq, i) => seq === i + 1);
            if (!dense || seqs.length !== watermark) {
              gaps++;
              samples.push({ watermark, seqs: seqs.slice(-5), length: seqs.length });
            }
            if (watermark < maxSeen) gaps++;
            maxSeen = watermark;
            reads++;
          }
          return { reads, gaps, samples: samples.slice(0, 3) };
        });
        const readerFiber = yield* Effect.forkChild(reader);
        yield* Effect.all(Arr.makeBy(writers, writer), { concurrency: "unbounded" });
        yield* Deferred.succeed(done, undefined);
        const observed = yield* Fiber.join(readerFiber);
        const total = yield* sql<{ n: number; max: number }>`select count(*)::int as n,
            max(seq)::int as max from sync_changes where workspace_id = ${workspaceId}`;
        return { ...observed, total: total[0] };
      }).pipe(
        Effect.scoped,
        Effect.tap((result) =>
          Effect.sync(() => {
            // Each transaction records its new contact and the shared one; plus the shared insert.
            const expected = writers * transactionsPerWriter * 2 + 1;
            expect(result.total).toEqual({ n: expected, max: expected });
            expect({ gaps: result.gaps, samples: result.samples }).toEqual({
              gaps: 0,
              samples: [],
            });
            expect(result.reads).toBeGreaterThan(5);
          }),
        ),
      ),
    );
  }, 120_000);
});
