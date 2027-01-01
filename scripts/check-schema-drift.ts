import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

class SchemaDriftError extends Schema.TaggedError<
  SchemaDriftError,
  { readonly brand: unique symbol }
>()("SchemaDriftError", { message: Schema.String }) {}

// The schema imports only these workspaces. A new import fails to resolve in the copy.
const workspaces = ["packages/db", "packages/domain"];
const database = "packages/db";
const migrations = `${database}/drizzle`;
const drizzleKit = "node_modules/drizzle-kit/bin.js";

const decodeReport = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ status: Schema.String })),
);

const run = Effect.fn("SchemaDrift.run")(function* (
  executable: string,
  args: readonly string[],
  options: ChildProcess.CommandOptions,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(executable, args, {
          ...options,
          stdin: "ignore",
          forceKillAfter: "2 seconds",
        }),
      );
      return yield* Effect.all(
        {
          stdout: handle.stdout.pipe(Stream.decodeText, Stream.mkString),
          stderr: handle.stderr.pipe(Stream.decodeText, Stream.mkString),
          exitCode: Effect.map(handle.exitCode, Number),
        },
        { concurrency: "unbounded" },
      );
    }),
  );
});

const checked = Effect.fn("SchemaDrift.checked")(function* (
  executable: string,
  args: readonly string[],
  cwd: string,
) {
  const result = yield* run(executable, args, { cwd });
  if (result.exitCode !== 0) {
    return yield* SchemaDriftError.make({
      message: `${executable} exited with ${result.exitCode}\n${result.stderr}`,
    });
  }
  return result.stdout;
});

/** Copies the schema, its snapshots and dependency links, without ignored files such as `.env`. */
export const prepareCopy = Effect.fn("SchemaDrift.prepareCopy")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "schema-drift-" });
  const listed = yield* checked(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...workspaces],
    root,
  );
  for (const file of Arr.dedupe(Arr.filter(Str.split(listed, "\0"), Str.isNonEmpty))) {
    const source = path.join(root, file);
    // A deleted file stays in the index until the deletion is staged.
    if (!(yield* fs.exists(source))) continue;
    const target = path.join(scratch, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.copyFile(source, target);
  }
  yield* fs.symlink(path.join(root, "node_modules"), path.join(scratch, "node_modules"));
  for (const workspace of workspaces) {
    const modules = path.join(scratch, workspace, "node_modules");
    // `cp -P` keeps Bun's relative links, so workspace imports resolve inside the copy.
    yield* checked("cp", ["-RP", path.join(root, workspace, "node_modules"), modules], root);
    yield* fs.remove(path.join(modules, ".cache"), { recursive: true, force: true });
  }
  return scratch;
});

const readTree = Effect.fn("SchemaDrift.readTree")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = new Map<string, string>();
  for (const entry of yield* fs.readDirectory(directory, { recursive: true })) {
    const file = path.join(directory, entry);
    const info = yield* fs.stat(file);
    if (info.type !== "File") continue;
    const content = yield* fs.readFileString(file);
    files.set(entry, content);
  }
  return files;
});

const treeChanges = (before: Map<string, string>, after: Map<string, string>) => {
  const files = Arr.sort([...new Set([...before.keys(), ...after.keys()])], Order.String);
  return Arr.flatMap(files, (file) => {
    const previous = before.get(file);
    const next = after.get(file);
    if (previous === next) return [];
    if (next === undefined) return [`deleted ${migrations}/${file}`];
    const change = `${previous === undefined ? "added" : "modified"} ${migrations}/${file}`;
    return Str.endsWith(".sql")(file) ? [change, next] : [change];
  });
};

/** Generates migrations in the copy and returns the reasons to reject it; empty means no drift. */
export const schemaDrift = Effect.fn("SchemaDrift.check")(function* (
  copy: string,
  timeout: Duration.Input = "60 seconds",
) {
  const path = yield* Path.Path;
  const directory = path.join(copy, migrations);
  const before = yield* readTree(directory);
  // The generator reads snapshots, but the migrator only reads sibling SQL files.
  const snapshots = Arr.filter(before.keys(), (file) => path.basename(file) === "snapshot.json");
  if (snapshots.length === 0) {
    return yield* SchemaDriftError.make({ message: `No snapshots found in ${migrations}` });
  }
  const missing = Arr.flatMap(snapshots, (snapshot) => {
    const sql = path.join(path.dirname(snapshot), "migration.sql");
    return before.has(sql) ? [] : [`missing ${migrations}/${sql}`];
  });
  if (missing.length > 0) return missing;
  const result = yield* run(
    process.execPath,
    ["--no-install", drizzleKit, "generate", "--output", "json"],
    {
      cwd: path.join(copy, database),
      // No inherited environment: port 1 refuses a connection if the command ever makes one.
      env: {
        HOME: copy,
        DATABASE_URL_UNPOOLED: "postgres://offline:offline@127.0.0.1:1/offline",
      },
      extendEnv: false,
    },
  ).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail(SchemaDriftError.make({ message: "drizzle-kit generate timed out" })),
    }),
  );
  const after = yield* readTree(directory);
  const changes = treeChanges(before, after);
  // Renames need an interactive answer. JSON mode reports them without writing any file.
  const clean = Option.exists(
    decodeReport(Str.trim(result.stdout)),
    (report) => report.status === "no_changes",
  );
  if (result.exitCode === 0 && clean) return changes;
  return [
    `drizzle-kit generate exited with ${result.exitCode}\n${Str.trim(result.stdout + result.stderr)}`,
    ...changes,
  ];
});

const main = Effect.fn("SchemaDrift.main")(function* () {
  const path = yield* Path.Path;
  const copy = yield* prepareCopy(path.resolve(import.meta.dir, ".."));
  const drift = yield* schemaDrift(copy);
  if (drift.length === 0) {
    yield* Console.log("Database schema matches the committed snapshots.");
    return 0;
  }
  yield* Console.error(Arr.join(drift, "\n"));
  yield* Console.error(
    "Database schema drift. Run `bun run db:generate` in packages/db and commit the new migration and snapshot.",
  );
  return 1;
});

if (import.meta.main) {
  main().pipe(
    Effect.scoped,
    Effect.catch((error) => Effect.as(Console.error(error.message), 2)),
    Effect.tap((exitCode) =>
      Effect.sync(() => {
        process.exitCode = exitCode;
      }),
    ),
    Effect.provide(BunServices.layer),
    BunRuntime.runMain,
  );
}
