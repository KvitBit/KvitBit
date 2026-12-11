import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { runTurbo } from "./turbo-run/runner";
import {
  parseRootPackageJson,
  parseRootTurboConfig,
  resolveFormalDispatch,
} from "./verify-formal/dispatch";

const runDirectUncached = (
  repoRoot: string,
  formalArgs: ReadonlyArray<string>,
): Effect.Effect<number> =>
  Effect.tryPromise({
    try: () => {
      const proc = Bun.spawn(["bun", "formal/run-formal.ts", ...formalArgs], {
        cwd: repoRoot,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      return proc.exited;
    },
    catch: () => 1,
  }).pipe(Effect.orElseSucceed(() => 1));

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      checks: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          kind: Schema.String,
          status: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
);

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = path.resolve(import.meta.dir, "..");
  const pkgText = yield* fs.readFileString(path.join(repoRoot, "package.json"));
  const turboText = yield* fs.readFileString(path.join(repoRoot, "turbo.json"));

  const pkg = Result.getOrThrow(parseRootPackageJson(pkgText));
  const turbo = Result.getOrThrow(parseRootTurboConfig(turboText));

  const manifestText = yield* fs.readFileString(path.join(repoRoot, "formal/manifest.json"));
  const manifest = yield* decodeManifest(manifestText);
  const skipped = Arr.filter(
    manifest.checks,
    (check) => check.status === "blocked" || (check.kind !== "tlc" && check.kind !== "replay"),
  );
  const plan = resolveFormalDispatch({
    skippedIds: new Set(Arr.map(skipped, (check) => check.id)),
    argv: process.argv.slice(2),
    rootScripts: pkg.scripts ?? {},
    rootTasks: turbo.tasks ?? {},
  });

  if (plan.kind === "error") {
    process.stderr.write(`verify:formal: ${plan.message}\n`);
    return 2;
  }

  if (plan.kind === "direct-uncached") {
    return yield* runDirectUncached(repoRoot, plan.formalArgs);
  }

  if (plan.skipped !== undefined) {
    const status = yield* runDirectUncached(
      repoRoot,
      Arr.flatMap(plan.skipped, (id) => ["--only", id]),
    );
    if (status !== 0 || plan.tasks.length === 0) return status;
  }

  // Paths alone cannot validate a replaced jar or Java binary.
  const java = yield* Config.String("FORMAL_JAVA").pipe(Config.withDefault(""));
  const jar = yield* Config.String("TLA2TOOLS").pipe(Config.withDefault(""));
  const cache = java !== "" || jar !== "" ? ["--cache=local:,remote:"] : [];
  return yield* runTurbo({
    argv: [...plan.tasks, ...plan.turboPassThrough, ...cache],
    cwd: repoRoot,
  });
});

const exitCode = await main.pipe(Effect.provide(BunServices.layer), Effect.runPromise);
process.exit(exitCode);
