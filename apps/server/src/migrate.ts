/**
 * Explicit migration runner (`bun apps/server/src/migrate.ts`), per board #871/#913 and rule S5.
 *
 * Uses `MIGRATION_OWNER` (`KVITBIT_DB_MIGRATION_OWNER_URL`, falling back to `DATABASE_URL_UNPOOLED`)
 * and applies BOTH:
 * 1. `@kvitbit/db` Drizzle SQL migrations (`packages/db/drizzle`), tracking applied hashes in
 *    `drizzle.__drizzle_migrations` (compatible with `drizzle-kit migrate` and `drizzle-orm`).
 * 2. Effect Cluster / Workflow SQL storage tables (`clusterStorageMigrationsLayer` from
 *    `@kvitbit/adapters/jobs`).
 *
 * Pass `--check-pending` for a read-only JSON report of pending Drizzle and Effect Cluster
 * migrations (deriving cluster heads directly from Effect's `SqlMessageStorage.migrations` and
 * `SqlRunnerStorage.migrations` with zero hardcoded version integers).
 *
 * Migrations NEVER run at server or worker boot.
 */

import { fileURLToPath } from "node:url";
import { PgClient } from "@effect/sql-pg";
import { clusterStorageMigrationsLayer } from "@kvitbit/adapters/jobs";
import { requireDatabaseRoleUrl } from "@kvitbit/config-contract";
import { readMigrationFiles } from "drizzle-orm/migrator";
import * as Arr from "effect/Array";
import * as SqlMessageStorage from "effect/cluster/SqlMessageStorage";
import * as SqlRunnerStorage from "effect/cluster/SqlRunnerStorage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { runServerMain } from "./logging/logger";

/** Resolves `packages/db/drizzle` via the `@kvitbit/db` workspace package. */
export const defaultMigrationsFolder = (): string =>
  fileURLToPath(new URL("../drizzle", import.meta.resolve("@kvitbit/db")));

const readLocalDrizzleMigrations = (migrationsFolder: string) =>
  Effect.try({
    try: () => readMigrationFiles({ migrationsFolder }),
    catch: (cause) => ({ cause }),
  }).pipe(Effect.catch(({ cause }) => Effect.die(cause)));

const readAppliedDrizzleHashes = Effect.fn("readAppliedDrizzleHashes")(function* (
  sql: SqlClient.SqlClient,
) {
  const exists = yield* sql.unsafe<{ readonly initialized: boolean }>(
    `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS initialized`,
  );
  if (exists[0]?.initialized !== true) return new Set<string>();
  const rows = yield* sql.unsafe<{ readonly hash: string }>(
    `SELECT hash FROM "drizzle"."__drizzle_migrations"`,
  );
  return new Set(Arr.map(rows, (row) => row.hash));
});

const readClusterJournalHead = Effect.fn("readClusterJournalHead")(function* (
  sql: SqlClient.SqlClient,
  table: "public.cluster_migrations" | "public.cluster_runner_migrations",
) {
  const exists = yield* sql.unsafe<{ readonly initialized: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS initialized",
    [table],
  );
  if (exists[0]?.initialized !== true) return -1;
  const rows = yield* sql.unsafe<{ readonly stamp: string | null }>(
    `SELECT max(migration_id)::text AS stamp FROM ${table}`,
  );
  return Number(rows[0]?.stamp ?? -1);
});

const latestMigrationId = (
  entries: ReadonlyArray<readonly [number, ...ReadonlyArray<unknown>]>,
): number => Arr.reduce(entries, -1, (max, [id]) => Math.max(max, id));

export const PendingMigrationsReport = Schema.Struct({
  appliedDrizzleHashes: Schema.Array(Schema.String),
  drizzlePendingCount: Schema.Finite,
  clusterPending: Schema.Boolean,
  pending: Schema.Finite,
});
export type PendingMigrationsReport = typeof PendingMigrationsReport.Type;

/**
 * Read-only check for pending Drizzle and Effect Cluster migrations. Derives expected cluster
 * migration heads directly from Effect's `SqlMessageStorage` and `SqlRunnerStorage` loaders.
 */
export const checkPendingMigrations = Effect.fn("checkPendingMigrations")(function* (
  migrationsFolder = defaultMigrationsFolder(),
) {
  const sql = yield* SqlClient.SqlClient;
  const migrations = yield* readLocalDrizzleMigrations(migrationsFolder);
  const appliedHashes = yield* readAppliedDrizzleHashes(sql);
  const drizzlePendingCount = Arr.filter(migrations, (m) => !appliedHashes.has(m.hash)).length;

  const messageMigrations = yield* SqlMessageStorage.migrations({});
  const runnerMigrations = yield* SqlRunnerStorage.migrations({});
  const expectedMessageHead = latestMigrationId(messageMigrations);
  const expectedRunnerHead = latestMigrationId(runnerMigrations);
  const appliedMessageHead = yield* readClusterJournalHead(sql, "public.cluster_migrations");
  const appliedRunnerHead = yield* readClusterJournalHead(sql, "public.cluster_runner_migrations");
  const clusterPending =
    appliedMessageHead < expectedMessageHead || appliedRunnerHead < expectedRunnerHead;

  return {
    appliedDrizzleHashes: [...appliedHashes],
    drizzlePendingCount,
    clusterPending,
    pending: drizzlePendingCount + Number(clusterPending),
  } satisfies PendingMigrationsReport;
});

/**
 * Applies all pending Drizzle SQL migrations from `migrationsFolder` through `SqlClient`.
 * Tracks applied migrations by hash in `drizzle.__drizzle_migrations` so parallel PRs whose
 * timestamps land out of order are still applied instead of being skipped behind `max(created_at)`.
 */
export const applyDrizzleMigrations = Effect.fn("applyDrizzleMigrations")(function* (
  migrationsFolder = defaultMigrationsFolder(),
) {
  const sql = yield* SqlClient.SqlClient;
  const migrations = yield* readLocalDrizzleMigrations(migrationsFolder);

  yield* sql.unsafe(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
  yield* sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `);

  const appliedHashes = yield* readAppliedDrizzleHashes(sql);

  let applied = 0;
  for (const migration of migrations) {
    if (appliedHashes.has(migration.hash)) continue;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const stmt of migration.sql) {
          const trimmed = Str.trim(stmt);
          if (trimmed !== "") {
            yield* sql.unsafe(trimmed);
          }
        }
        yield* sql.unsafe(
          `INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)`,
          [migration.hash, migration.folderMillis],
        );
      }),
    );
    applied++;
  }

  return { total: migrations.length, applied } as const;
});

/**
 * Applies BOTH `@kvitbit/db` Drizzle migrations AND Effect Cluster/Workflow SQL tables.
 * Requires `SqlClient` connected as the schema owner over the direct (unpooled) endpoint.
 */
export const runMigrations = Effect.fn("runMigrations")(function* (
  migrationsFolder = defaultMigrationsFolder(),
) {
  const drizzleResult = yield* applyDrizzleMigrations(migrationsFolder);
  yield* Effect.logInfo("Applied Drizzle migrations", drizzleResult);

  yield* Layer.build(clusterStorageMigrationsLayer).pipe(Effect.scoped);
  yield* Effect.logInfo("Applied Effect Cluster SQL storage migrations");

  return drizzleResult;
});

/** Owner-role direct Postgres layer reading `MIGRATION_OWNER` (`KVITBIT_DB_MIGRATION_OWNER_URL` / `DATABASE_URL_UNPOOLED`). */
export const UnpooledOwnerDatabaseLive = requireDatabaseRoleUrl("MIGRATION_OWNER").pipe(
  Effect.map((url) =>
    PgClient.layer({
      url,
      maxConnections: 1,
      applicationName: "kvitbit-migrate",
    }),
  ),
  Layer.unwrap,
);

const encodeReport = Schema.encodeEffect(Schema.fromJsonString(PendingMigrationsReport));

const cliProgram = Effect.fn("migrateCli")(function* (args: readonly string[]) {
  if (Arr.contains(args, "--check-pending")) {
    const report = yield* checkPendingMigrations();
    const json = yield* encodeReport(report);
    process.stdout.write(`${json}\n`);
    return;
  }
  yield* runMigrations();
});

// Older Node versions lack import.meta.main.
const entryPath = process.argv[1] ?? "";
const isMain =
  import.meta.main ??
  (Str.endsWith("migrate.ts")(entryPath) || Str.endsWith("migrate.js")(entryPath));

if (isMain) {
  runServerMain(cliProgram(process.argv.slice(2)).pipe(Effect.provide(UnpooledOwnerDatabaseLive)));
}
