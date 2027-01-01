import { CryptoHasher } from "bun";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { contractionSourceRefs, discoverMigrationFiles } from "./migration-contracts";
import type { MigrationPort } from "./orchestrator";
import {
  type CommandRunner,
  command,
  decode,
  failure,
  failureWith,
  json,
  makeCommand,
} from "./support";

const root = new URL("../../../../", import.meta.url).pathname;

const PendingMigrationsReportSchema = Schema.Struct({
  appliedDrizzleHashes: Schema.Array(Schema.String),
  drizzlePendingCount: Schema.Finite,
  clusterPending: Schema.Boolean,
  pending: Schema.Finite,
});

const decodePendingReport = decode(
  PendingMigrationsReportSchema,
  "Invalid pending migration report from apps/server/src/migrate.ts --check-pending",
);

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

/**
 * Delegates Drizzle + Effect Cluster pending-migration inspection to `apps/server/src/migrate.ts --check-pending`
 * so Effect's own `SqlMessageStorage` / `SqlRunnerStorage` migration tables remain the single source of truth.
 */
const checkPendingReport = (shell: CommandRunner) =>
  shell(["bun", "apps/server/src/migrate.ts", "--check-pending"], {
    cwd: root,
    label: "Check pending migrations",
    // The runner logs its failure cause to stdout, so a failed check must report that stream.
    diagnosticStdout: true,
  }).pipe(Effect.flatMap(json), Effect.flatMap(decodePendingReport));

const pendingMigrations = Effect.fn("Release.pendingMigrations")(function* (
  fs: FileSystem.FileSystem,
  shell: CommandRunner,
) {
  const files = yield* discoverMigrationFiles(root).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.mapError(failureWith("Could not read migration files")),
  );
  if (files.links.length > 0) {
    return yield* failure("Linked release migration paths are unsupported");
  }
  const report = yield* checkPendingReport(shell);
  const appliedHashes = new Set(report.appliedDrizzleHashes);
  const loaded = yield* Effect.forEach(
    files.candidates,
    (file) =>
      fs.readFileString(file).pipe(
        Effect.mapBoth({
          onSuccess: (sql) => ({ file, sql }),
          onFailure: failureWith(`Could not read migration ${file}`),
        }),
      ),
    { concurrency: 1 },
  );
  // Match applyDrizzleMigrations by hash so out-of-order timestamps are never skipped.
  const pendingFiles = pendingDrizzleFiles({ migrations: loaded, appliedHashes });
  return { pendingFiles, pending: pendingFiles.length + Number(report.clusterPending) };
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
    .pipe(Effect.mapError(failureWith(`Could not read pending migration ${file}`)));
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
    pending: () => Effect.map(pendingMigrations(fs, shell), ({ pending }) => pending),
    preflight: Effect.fn(function* () {
      const { pendingFiles, pending } = yield* pendingMigrations(fs, shell);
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
