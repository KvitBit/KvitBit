/**
 * MCP resource event commit-ordering & subscription cap contention on a real Postgres 17
 * (ADR-0016; PGlite runs on a single connection). CI's `pg-contention` job discovers and runs
 * `*.contention.ts` with `KVITBIT_CONTENTION_PG_URL`; locally set it or `KVITBIT_TEST_PG_URL`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PgClient } from "@effect/sql-pg";
import { migrationsFolder } from "@kvitbit/adapters/testing";
import { UserId } from "@kvitbit/domain/contract";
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
import { McpSessionsRepo, McpSessionsRepoSql } from "../../src/persistence/repos/mcpSessions";
import { seedWorkspace } from "./support";

const adminUrl = Config.Redacted("KVITBIT_CONTENTION_PG_URL").pipe(
  Config.orElse(() => Config.Redacted("KVITBIT_TEST_PG_URL")),
  Config.option,
  Effect.runSync,
  Option.getOrUndefined,
);

const lockWaitCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ n: number }>`select count(*)::int as n from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'`;
  return rows[0]?.n ?? 0;
});

const waitForLockWaiters = (target: number) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 250; attempt += 1) {
      if ((yield* lockWaitCount) >= target) return;
      yield* Effect.sleep("20 millis");
    }
    return yield* Effect.die(new Error(`expected at least ${target} lock waiter(s)`));
  });

const seedSubscribedSession = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { workspaceId, seriesId } = yield* seedWorkspace;
  const userId = UserId.make(SecureRandom.uuidV7Unsafe());
  yield* sql`insert into auth."user" (id, name, email, email_verified)
    values (${userId}, 'Contention User', ${`${userId}@example.test`}, true)`;
  const repo = yield* McpSessionsRepo;
  const session = yield* repo.create({
    id: `mcps_${Str.replaceAll("-", "")(SecureRandom.uuidV7Unsafe())}`,
    workspaceId,
    userId,
    grantId: "grant-contention",
    protocolVersion: "2025-11-25",
    now: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  return { workspaceId, seriesId, userId, sessionId: session.id };
});

describe.skipIf(adminUrl === undefined)("MCP subscriptions contention on Postgres", () => {
  const dbName = `kvitbit_mcp_test_${Str.replaceAll("-", "")(SecureRandom.uuidV7Unsafe())}`;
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
    McpSessionsRepoSql.pipe(
      Layer.provideMerge(
        PgClient.layer({ url: Redacted.make(testUrl.toString()), maxConnections: 16 }),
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
    "mcp_emit_resource_event serializes seq allocation on sync_watermarks so no event is skipped across concurrent commits",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const repo = yield* McpSessionsRepo;
          const { workspaceId, seriesId, userId, sessionId } = yield* seedSubscribedSession;
          const uris = ["kvitbit://workspace", "kvitbit://contacts"] as const;
          for (const uri of uris) {
            yield* repo.subscribe({
              id: SecureRandom.uuidV7Unsafe(),
              workspaceId,
              sessionId,
              uri,
              maxSubscriptions: 100,
              now: "2026-01-01T00:00:00.000Z",
            });
          }
          // Seed watermark row so blocker can hold FOR NO KEY UPDATE on it.
          yield* sql`insert into sync_watermarks (workspace_id, seq) values (${workspaceId}, 0)
          on conflict (workspace_id) do nothing`;

          const lockAcquired = yield* Deferred.make<void>();
          const releaseLock = yield* Deferred.make<void>();
          const baselineWaiters = yield* lockWaitCount;

          // Connection A holds the Workspace watermark lock while B and C attempt to commit.
          const blocker = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`select 1 from sync_watermarks where workspace_id = ${workspaceId} for no key update`;
                yield* Deferred.succeed(lockAcquired, undefined);
                yield* Deferred.await(releaseLock);
              }),
            )
            .pipe(Effect.forkChild);
          yield* Deferred.await(lockAcquired);

          // Connection B updates numbering_series (deferred constraint trigger) + inserts contact (sync_changes trigger).
          const contactId = SecureRandom.uuidV7Unsafe();
          const tx1 = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`update numbering_series set name = 'Tx1 Series' where id = ${seriesId}`;
                yield* sql`insert into contacts (id, workspace_id, name, country)
                values (${contactId}, ${workspaceId}, 'Tx1 Contact', 'CZ')`;
              }),
            )
            .pipe(Effect.forkChild);

          // Connection C updates workspace only; without watermark locking this could overtake tx1's seq.
          const tx2 = yield* sql
            .withTransaction(sql`update workspaces set name = 'Tx2 Name' where id = ${workspaceId}`)
            .pipe(Effect.forkChild);

          // Both tx1 and tx2 must block on sync_watermarks at COMMIT rather than allocating seq early.
          yield* waitForLockWaiters(baselineWaiters + 2);
          const beforeRelease = yield* repo.listEventsAfter({
            workspaceId,
            userId,
            uris,
            afterSeq: 0,
            limit: 50,
          });
          expect(beforeRelease).toHaveLength(0);

          yield* Deferred.succeed(releaseLock, undefined);
          yield* Fiber.joinAll([blocker, tx1, tx2]);

          const eventsAfterCommit = yield* repo.listEventsAfter({
            workspaceId,
            userId,
            uris,
            afterSeq: 0,
            limit: 50,
          });
          const seenUris = Arr.map(eventsAfterCommit, (ev) => ev.uri);
          // Both workspace updates and the contact creation must appear in strictly increasing seq order.
          expect(Arr.filter(seenUris, (u) => u === "kvitbit://workspace")).toHaveLength(2);
          expect(seenUris).toContain("kvitbit://contacts");
          for (let i = 1; i < eventsAfterCommit.length; i += 1) {
            const prev = eventsAfterCommit[i - 1];
            const cur = eventsAfterCommit[i];
            expect(cur !== undefined && prev !== undefined && cur.seq > prev.seq).toBe(true);
          }
        }),
      ),
    30_000,
  );

  test(
    "concurrent subscribe calls across connections strictly enforce maxSubscriptions cap",
    () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const repo = yield* McpSessionsRepo;
          const { workspaceId, sessionId } = yield* seedSubscribedSession;
          const cap = 10;
          const attempts = Arr.makeBy(24, (index) =>
            repo.subscribe({
              id: SecureRandom.uuidV7Unsafe(),
              workspaceId,
              sessionId,
              uri: `kvitbit://documents/01952000-0000-7000-8000-${Str.padStart(12, "0")(String(index))}`,
              maxSubscriptions: cap,
              now: "2026-01-01T00:00:00.000Z",
            }),
          );
          const outcomes = yield* Effect.all(attempts, { concurrency: "unbounded" });
          const subscribed = Arr.filter(outcomes, (o) => o === "subscribed");
          const capped = Arr.filter(outcomes, (o) => o === "cap_exceeded");
          const stored = yield* repo.listSubscriptions(workspaceId, sessionId);

          expect(subscribed).toHaveLength(cap);
          expect(capped).toHaveLength(24 - cap);
          expect(stored).toHaveLength(cap);
        }),
      ),
    30_000,
  );
});
