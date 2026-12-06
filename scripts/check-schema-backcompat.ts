import { parseArgs } from "node:util";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { migrationCompatibilityRefs, runCommand } from "./check-migration-compat";

class SchemaBackcompatError extends Schema.TaggedError<
  SchemaBackcompatError,
  { readonly brand: unique symbol }
>()("SchemaBackcompatError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

const usage = "Usage: bun scripts/check-schema-backcompat.ts --base <ref>";
const migrations = "packages/db/drizzle";

const checked = Effect.fn("SchemaBackcompat.checked")(function* (
  command: string,
  args: string[],
  cwd?: string,
) {
  const result = yield* runCommand(command, args, cwd);
  if (result.exitCode !== 0) {
    return yield* SchemaBackcompatError.make({
      message: `${command} ${Arr.join(args, " ")}\n${result.stdout}${result.stderr}`,
    });
  }
});

const checkRevision = Effect.fn("SchemaBackcompat.checkRevision")(function* (ref: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "schema-backcompat-" });
  const archive = path.join(scratch, "base.tar");
  yield* Console.log(`Checking ${ref} against current migrations`);
  yield* checked("git", ["archive", "--format=tar", "--output", archive, ref]);
  yield* checked("tar", ["-xf", archive, "-C", scratch]);
  yield* fs.remove(path.join(scratch, migrations), { recursive: true });
  yield* fs.copy(path.resolve(migrations), path.join(scratch, migrations));
  yield* checked(process.execPath, ["install", "--frozen-lockfile"], scratch);
  // These suites exercise old SQL operations and replay an upgrade on populated PGlite.
  yield* checked(
    process.execPath,
    [
      "test",
      "./packages/adapters/test/sql/primitives.test.ts",
      "./packages/db/test/server-persistence-alignment.test.ts",
    ],
    scratch,
  );
  yield* Console.log(`PGlite compatibility passed for ${ref}`);
});

const main = Effect.fn("SchemaBackcompat.main")(function* (args: string[]) {
  const base = yield* Effect.try({
    try: () => parseArgs({ args, options: { base: { type: "string" } } }).values.base,
    catch: (cause) => SchemaBackcompatError.make({ message: usage, cause }),
  });
  if (base === undefined) return yield* SchemaBackcompatError.make({ message: usage });
  const refs = yield* migrationCompatibilityRefs(base);
  for (const ref of refs) yield* Effect.scoped(checkRevision(ref));
  if (refs.length === 0) yield* Console.log("No new migrations to check against PGlite");
});

if (import.meta.main) {
  main(Bun.argv.slice(2)).pipe(Effect.provide(BunServices.layer), BunRuntime.runMain);
}
