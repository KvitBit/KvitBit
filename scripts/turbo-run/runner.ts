import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { resolveTurboRunConfig, type TurboRunEnv, withCacheDir } from "./config";
import { analyzeDryRun, runDryRun } from "./dry-run";

class TurboError extends Schema.TaggedError<TurboError, { readonly brand: unique symbol }>()(
  "TurboError",
  { cause: Schema.Unknown },
) {}

const resolveTurboBinary = Effect.fn("TurboRun.resolveTurboBinary")(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const localBin = path.join(cwd, "node_modules", ".bin", "turbo");
  const exists = yield* fs.exists(localBin);
  return exists ? localBin : "turbo";
});

const execute = Effect.fn("TurboRun.execute")(function* (
  command: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  const proc = yield* Effect.try({
    try: () =>
      Bun.spawn([...command], { cwd, env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }),
    catch: (cause) => TurboError.make({ cause }),
  });
  const forward = () => proc.kill("SIGTERM");
  process.on("SIGHUP", forward);
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  return yield* Effect.tryPromise({
    try: () => proc.exited,
    catch: (cause) => TurboError.make({ cause }),
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        process.off("SIGHUP", forward);
        process.off("SIGINT", forward);
        process.off("SIGTERM", forward);
      }),
    ),
  );
});

const runScoped = Effect.fn("TurboRun.runTurbo")(function* (params: {
  readonly argv: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}) {
  const cwd = params.cwd ?? process.cwd();
  const env = params.env ?? process.env;
  const turboBin = yield* resolveTurboBinary(cwd);
  const config = resolveTurboRunConfig({ args: params.argv, env: env satisfies TurboRunEnv });
  const effectiveArgs = withCacheDir({ args: params.argv, cacheDir: config.cacheDir });

  const direct = [turboBin, "run", ...effectiveArgs];
  if (!config.singleflightEnabled || Bun.which("bash") === null || Bun.which("flock") === null) {
    return yield* execute(direct, cwd, env);
  }

  const fs = yield* FileSystem.FileSystem;
  const start = yield* fs.makeTempFileScoped({ prefix: "turbo-start-" });
  const dryRun = yield* runDryRun({ turboBin, args: effectiveArgs, cwd, env });
  if (dryRun === undefined) return yield* execute(direct, cwd, env);
  const plan = analyzeDryRun(dryRun);
  if (!plan.eligible) return yield* execute(direct, cwd, env);

  const path = yield* Path.Path;
  const supervisor = path.join(import.meta.dir, "supervise.sh");
  // Bash otherwise reads the supervisor incrementally during long-running checks.
  const source = yield* fs.readFileString(supervisor);
  const shared = path.resolve(cwd, config.singleflightDir);
  const tasks = Arr.flatMap(plan.hashes, (hash) => {
    const output = plan.outputs.get(hash);
    if (output === undefined) return [`${hash}:logs`];
    return [
      `${hash}:outputs:${output.directory}`,
      String(output.patterns.length),
      ...output.patterns,
    ];
  });
  return yield* execute(
    ["bash", "-c", source, supervisor, shared, start, ...tasks, "--", ...direct],
    cwd,
    env,
  );
});

export const runTurbo = (params: Parameters<typeof runScoped>[0]) =>
  Effect.scoped(runScoped(params));
