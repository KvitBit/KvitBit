import { SQL } from "bun";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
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

const pendingMigrations = Effect.fn(function* (fs: FileSystem.FileSystem) {
  const directories = yield* fs
    .readDirectory(migrations)
    .pipe(Effect.mapError(() => failure("Could not read migration files")));
  const { drizzle, clusterPending } = yield* database;
  const directoriesToApply = Arr.filter(directories, (name) => migrationTimestamp(name) > drizzle);
  return { directoriesToApply, pending: directoriesToApply.length + Number(clusterPending) };
});

const contractionMarker = /^\s*--[ \t]*kvitbit:contract-after\b.*$/gm;
const contractionAnnotation =
  /^\s*--[ \t]*kvitbit:contract-after=([a-fA-F0-9]{4,40})[ \t]+reason=[ \t]*\S.*$/;

export const resolveSourceSha = (ref: string) =>
  command(["git", "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {
    cwd: root,
    label: "Resolve release source commit",
  });

export const isSourceAncestor = Effect.fn(function* (ancestor: string, descendant: string) {
  return yield* command(["git", "merge-base", "--all", "--", ancestor, descendant], {
    cwd: root,
  }).pipe(
    Effect.map((bases) => Arr.contains(Str.split(bases, "\n"), ancestor)),
    Effect.orElseSucceed(() => false),
  );
});

const contractionPrerequisites = Effect.fn(function* (
  fs: FileSystem.FileSystem,
  directory: string,
) {
  const sql = yield* fs
    .readFileString(`${migrations}/${directory}/migration.sql`)
    .pipe(Effect.mapError(() => failure(`Could not read pending migration ${directory}`)));
  return yield* Effect.forEach(
    Option.getOrElse(Str.match(sql, contractionMarker), () => []),
    (marker) => {
      const sha = contractionAnnotation.exec(marker)?.[1];
      return sha === undefined
        ? Effect.fail(failure(`Invalid contraction annotation in ${directory}`))
        : resolveSourceSha(sha);
    },
    { concurrency: 1 },
  );
});

export const makeMigrations = (fs: FileSystem.FileSystem): MigrationPort => ({
  pending: () => Effect.map(pendingMigrations(fs), ({ pending }) => pending),
  preflight: Effect.fn(function* () {
    const { directoriesToApply, pending } = yield* pendingMigrations(fs);
    const prerequisites = yield* Effect.forEach(
      directoriesToApply,
      (directory) => contractionPrerequisites(fs, directory),
      { concurrency: 1 },
    );
    return { pending, contractionPrerequisites: [...new Set(prerequisites.flat())] };
  }),
  migrate: () => command(["bun", "apps/server/src/migrate.ts"], { cwd: root }).pipe(Effect.asVoid),
});
