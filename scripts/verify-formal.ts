import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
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

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = path.resolve(import.meta.dir, "..");
  const pkgText = yield* fs.readFileString(path.join(repoRoot, "package.json"));
  const turboText = yield* fs.readFileString(path.join(repoRoot, "turbo.json"));

  const pkg = Result.getOrThrow(parseRootPackageJson(pkgText));
  const turbo = Result.getOrThrow(parseRootTurboConfig(turboText));

  const plan = resolveFormalDispatch({
    argv: process.argv.slice(2),
    rootScripts: pkg.scripts ?? {},
    rootTasks: turbo.tasks ?? {},
  });

  if (plan.kind === "error") {
    process.stderr.write(`verify:formal: ${plan.message}\n`);
    return 1;
  }

  if (plan.kind === "direct-uncached") {
    return yield* runDirectUncached(repoRoot, plan.formalArgs);
  }

  return yield* runTurbo({
    argv: [...plan.tasks, ...plan.turboPassThrough],
    cwd: repoRoot,
  });
});

const exitCode = await main.pipe(Effect.provide(BunServices.layer), Effect.runPromise);
process.exit(exitCode);
