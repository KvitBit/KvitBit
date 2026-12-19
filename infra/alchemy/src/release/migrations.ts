import { CryptoHasher, SQL } from "bun";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { contractionSourceRefs, discoverMigrationFiles } from "./migration-contracts";
import type { MigrationPort } from "./orchestrator";
import { type CommandRunner, command, config, failure, makeCommand } from "./support";

const root = new URL("../../../../", import.meta.url).pathname;
// Drizzle derives the journal position from the first fourteen characters of the directory.
export const migrationTimestamp = (file: string) => {
  const name = Str.split(file, "/").at(-2) ?? "";
  const component = (start: number, end: number) =>
    Number.parseInt(Str.slice(name, start, end), 10);
  return Date.UTC(
    component(0, 4),
    component(4, 6) - 1,
    component(6, 8),
    component(8, 10),
    component(10, 12),
    component(12, 14),
  );
};

export const migrationHash = (sql: string) => new CryptoHasher("sha256").update(sql).digest("hex");

export const pendingDrizzleFiles = ({
  migrations,
  appliedHashes,
}: {
  readonly migrations: ReadonlyArray<{ readonly file: string; readonly sql: string }>;
  readonly appliedHashes: ReadonlySet<string>;
}) =>
  Arr.map(
    Arr.filter(migrations, (entry) => !appliedHashes.has(migrationHash(entry.sql))),
    (entry) => entry.file,
  );

const appliedDrizzleHashes = Effect.fn(function* (sql: SQL) {
  const operation = { catch: () => failure("Could not read the database migration journal") };
  const rows = yield* Effect.tryPromise({
    ...operation,
    try: () =>
      sql<
        { initialized: boolean }[]
      >`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS initialized`,
  });
  if (rows[0]?.initialized !== true) return new Set<string>();

  const applied = yield* Effect.tryPromise({
    ...operation,
    try: () => sql<{ hash: string }[]>`SELECT hash FROM drizzle.__drizzle_migrations`,
  });
  return new Set(Arr.map(applied, (row) => row.hash));
});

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
    const appliedHashes = yield* appliedDrizzleHashes(sql);
    const messages = yield* journalPosition(sql, "public.cluster_migrations", "migration_id");
    const runners = yield* journalPosition(sql, "public.cluster_runner_migrations", "migration_id");
    // Match the migration heads shipped by Effect 4.2.0.
    return { appliedHashes, clusterPending: messages < 6 || runners < 1 };
  }),
  (sql) => Effect.promise(() => sql.close()),
);

const pendingMigrations = Effect.fn(function* (fs: FileSystem.FileSystem) {
  const files = yield* discoverMigrationFiles(root).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.mapError(() => failure("Could not read migration files")),
  );
  if (files.links.length > 0)
    return yield* failure("Linked release migration paths are unsupported");
  const { appliedHashes, clusterPending } = yield* database;
  const loaded = yield* Effect.forEach(
    files.candidates,
    (file) =>
      fs.readFileString(file).pipe(
        Effect.mapBoth({
          onSuccess: (sql) => ({ file, sql }),
          onFailure: () => failure(`Could not read migration ${file}`),
        }),
      ),
    { concurrency: 1 },
  );
  // Match applyDrizzleMigrations by hash so out-of-order timestamps are never skipped.
  const pendingFiles = pendingDrizzleFiles({ migrations: loaded, appliedHashes });
  return { pendingFiles, pending: pendingFiles.length + Number(clusterPending) };
});

export const resolveSourceSha = (ref: string) =>
  command(["git", "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {
    cwd: root,
    label: "Resolve release source commit",
  });

export const isSourceAncestor = Effect.fn(function* (ancestor: string, descendant: string) {
  return yield* command(["git", "merge-base", "--all", "--", ancestor, descendant], {
    cwd: root,
    allowExitCode: 1,
  }).pipe(Effect.map((bases) => Arr.contains(Str.split(bases, "\n"), ancestor)));
});

const contractionPrerequisites = Effect.fn(function* (
  fs: FileSystem.FileSystem,
  shell: CommandRunner,
  file: string,
) {
  const sql = yield* fs
    .readFileString(file)
    .pipe(Effect.mapError(() => failure(`Could not read pending migration ${file}`)));
  return yield* Effect.forEach(
    contractionSourceRefs(sql),
    (ref) =>
      shell(["git", "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {
        cwd: root,
        label: "Resolve release source commit",
      }),
    { concurrency: 1 },
  );
});

export const makeMigrations = Effect.fn(function* (fs: FileSystem.FileSystem) {
  const shell = yield* makeCommand();
  const port: MigrationPort = {
    pending: () => Effect.map(pendingMigrations(fs), ({ pending }) => pending),
    preflight: Effect.fn(function* () {
      const { pendingFiles, pending } = yield* pendingMigrations(fs);
      const prerequisites = yield* Effect.forEach(
        pendingFiles,
        (file) => contractionPrerequisites(fs, shell, file),
        { concurrency: 1 },
      );
      return { pending, contractionPrerequisites: [...new Set(prerequisites.flat())] };
    }),
    migrate: () =>
      shell(["bun", "apps/server/src/migrate.ts"], { cwd: root, diagnosticStdout: true }).pipe(
        Effect.asVoid,
      ),
  };
  return port;
});
