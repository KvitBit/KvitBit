import * as BunServices from "@effect/platform-bun/BunServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { buildLeafArgs, SUMMARY_REL_PATH } from "./plan";

const readOptional = (name: string) => Config.String(name).pipe(Config.withDefault(""));

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const leafEnv = {
    KVITBIT_MUTANTS_DIFF_SHA: yield* readOptional("KVITBIT_MUTANTS_DIFF_SHA"),
    KVITBIT_MUTANTS_RANGE: yield* readOptional("KVITBIT_MUTANTS_RANGE"),
    KVITBIT_MUTANTS_MAX: yield* readOptional("KVITBIT_MUTANTS_MAX"),
    KVITBIT_MUTANTS_ADVISORY: yield* readOptional("KVITBIT_MUTANTS_ADVISORY"),
    KVITBIT_MUTANTS_FORMAT: yield* readOptional("KVITBIT_MUTANTS_FORMAT"),
    KVITBIT_MUTANTS_EXCLUDES: yield* readOptional("KVITBIT_MUTANTS_EXCLUDES"),
    KVITBIT_MUTANTS_EXPORTED_ONLY: yield* readOptional("KVITBIT_MUTANTS_EXPORTED_ONLY"),
    KVITBIT_MUTANTS_JOBS: yield* readOptional("KVITBIT_MUTANTS_JOBS"),
  };
  const summaryPath = path.resolve(process.cwd(), SUMMARY_REL_PATH);
  yield* fs.makeDirectory(path.dirname(summaryPath), { recursive: true }).pipe(Effect.ignore);

  const args = buildLeafArgs(leafEnv);
  // Strip GITHUB_STEP_SUMMARY so the outer wrapper replays the cached summary on both hits and misses.
  const childEnv = { ...process.env, GITHUB_STEP_SUMMARY: undefined };

  const exitCode = yield* Effect.tryPromise({
    try: () =>
      Bun.spawn(["bun", "mutant-cafe", ...args], {
        cwd: process.cwd(),
        env: childEnv,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }).exited,
    catch: () => 1,
  }).pipe(Effect.orElseSucceed(() => 1));

  // Keep Turbo's declared summary artifact present in text mode without altering mutant-cafe's console output.
  if (exitCode === 0 && leafEnv.KVITBIT_MUTANTS_FORMAT !== "github") {
    yield* fs.writeFileString(summaryPath, "").pipe(Effect.ignore);
  }

  return exitCode;
});

const exitCode = await main.pipe(Effect.provide(BunServices.layer), Effect.runPromise);
process.exit(exitCode);
