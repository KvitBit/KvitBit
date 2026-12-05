import { SQL } from "bun";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import type { MigrationPort } from "./orchestrator";
import { command, config, failure } from "./support";

const root = new URL("../../../../", import.meta.url).pathname;
const migrations = `${root}packages/db/drizzle`;
const migrationName = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/;

const migrationTimestamp = (directory: string) => {
  const match = migrationName.exec(directory);
  return match === null
    ? -1
    : Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
};

const journalPosition = Effect.fn(function* (sql: SQL, journal: string, field: string) {
  const operation = { catch: () => failure("Could not read the database migration journal") };
  const rows = yield* Effect.tryPromise({
    ...operation,
    try: () =>
      sql<{ initialized: boolean }[]>`SELECT to_regclass(${journal}) IS NOT NULL AS initialized`,
  });
  if (rows[0]?.initialized !== true) return -1;

  const applied = yield* Effect.tryPromise({
    ...operation,
    try: () =>
      sql<
        { stamp: string | null }[]
      >`SELECT max(${sql(field)})::text AS stamp FROM ${sql(journal)}`,
  });
  return Number(applied[0]?.stamp ?? -1);
});

const connect = config(Config.Redacted("DATABASE_URL_UNPOOLED")).pipe(
  Effect.flatMap((url) =>
    Effect.try({
      try: () => new SQL(Redacted.value(url)),
      catch: () => failure("Invalid direct database connection configuration"),
    }),
  ),
);

const database = Effect.acquireUseRelease(
  connect,
  Effect.fn(function* (sql) {
    const drizzle = yield* journalPosition(sql, "drizzle.__drizzle_migrations", "created_at");
    const messages = yield* journalPosition(sql, "public.cluster_migrations", "migration_id");
    const runners = yield* journalPosition(sql, "public.cluster_runner_migrations", "migration_id");
    // Match the migration heads shipped by Effect 4.2.0.
    return { drizzle, clusterPending: messages < 6 || runners < 1 };
  }),
  (sql) => Effect.promise(() => sql.close()),
);

export const makeMigrations = (fs: FileSystem.FileSystem): MigrationPort => ({
  pending: Effect.fn(function* () {
    const directories = yield* fs
      .readDirectory(migrations)
      .pipe(Effect.mapError(() => failure("Could not read migration files")));
    const { drizzle, clusterPending } = yield* database;
    const pending = Arr.filter(directories, (name) => migrationTimestamp(name) > drizzle);
    return pending.length + Number(clusterPending);
  }),
  migrate: () => command(["bun", "apps/server/src/migrate.ts"], { cwd: root }).pipe(Effect.asVoid),
});
