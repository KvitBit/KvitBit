import * as BunServices from "@effect/platform-bun/BunServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Str from "effect/String";
import {
  buildLeafEnv,
  type MutantsTarget,
  parseMutantsInvocation,
  SUMMARY_REL_PATH,
} from "./run-mutants/plan";
import { runTurbo } from "./turbo-run/runner";

const runDirectUncached = (
  repoRoot: string,
  target: MutantsTarget,
  args: ReadonlyArray<string>,
): Effect.Effect<number> =>
  Effect.tryPromise({
    try: () =>
      Bun.spawn(
        [
          "bun",
          "--cwd",
          target.packageDir,
          "mutant-cafe",
          "--tsconfig",
          "tsconfig.mutants.json",
          ...args,
        ],
        {
          cwd: repoRoot,
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
        },
      ).exited,
    catch: () => 1,
  }).pipe(Effect.orElseSucceed(() => 1));

const computePackageDiffSha = (
  repoRoot: string,
  target: MutantsTarget,
  range: string,
): Effect.Effect<Option.Option<string>> =>
  Effect.tryPromise({
    try: () => {
      const proc = Bun.spawn(
        ["git", "diff", "--no-ext-diff", "--no-color", range, "--", target.packageDir],
        { cwd: repoRoot, stdin: "ignore", stdout: "pipe", stderr: "ignore" },
      );
      return Promise.all([proc.exited, new Response(proc.stdout).text()]).then(([code, stdout]) =>
        code === 0 ? Option.some(Bun.CryptoHasher.hash("sha256", stdout, "hex")) : Option.none(),
      );
    },
    catch: () => Option.none<string>(),
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

const appendStepSummary = Effect.fn("RunMutants.appendStepSummary")(function* (
  summaryPath: string,
  stepSummaryPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(summaryPath);
  if (!exists) return;
  const content = yield* fs.readFileString(summaryPath);
  if (content === "") return;
  const payload = Str.endsWith("\n")(content) ? content : `${content}\n`;
  yield* fs.writeFileString(stepSummaryPath, payload, { flag: "a" });
});

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = path.resolve(import.meta.dir, "..");
  const plan = parseMutantsInvocation(process.argv.slice(2));

  if (plan._tag === "Error") {
    process.stderr.write(`run-mutants: ${plan.message}\n`);
    return 2;
  }

  if (plan._tag === "DirectUncached") {
    return yield* runDirectUncached(repoRoot, plan.target, plan.args);
  }

  const diffSha =
    plan.range === undefined
      ? Option.some("full")
      : yield* computePackageDiffSha(repoRoot, plan.target, plan.range);

  if (Option.isNone(diffSha)) {
    return yield* runDirectUncached(repoRoot, plan.target, plan.rawArgs);
  }

  const summaryPath = path.join(repoRoot, plan.target.packageDir, SUMMARY_REL_PATH);
  yield* fs.remove(summaryPath, { force: true }).pipe(Effect.ignore);

  const leafEnv = buildLeafEnv({ plan, diffSha: diffSha.value });
  const exitCode = yield* runTurbo({
    argv: [`${plan.target.workspace}#mutants`],
    cwd: repoRoot,
    env: { ...process.env, ...leafEnv },
  });

  const stepSummaryPath = yield* Config.String("GITHUB_STEP_SUMMARY").pipe(Config.withDefault(""));
  if (plan.format === "github" && stepSummaryPath !== "") {
    yield* appendStepSummary(summaryPath, stepSummaryPath).pipe(Effect.ignore);
  }

  return exitCode;
});

const exitCode = await main.pipe(Effect.provide(BunServices.layer), Effect.runPromise);
process.exit(exitCode);
