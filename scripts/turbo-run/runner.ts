import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { resolveTurboRunConfig, type TurboRunEnv, withCacheDir } from "./config";
import { analyzeDryRun, runDryRun } from "./dry-run";
import { isFlockAvailable } from "./flock";
import { type CommandExecution, runWithSingleflight } from "./singleflight";

const resolveTurboBinary = Effect.fn("TurboRun.resolveTurboBinary")(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const localBin = path.join(cwd, "node_modules", ".bin", "turbo");
  const exists = yield* fs.exists(localBin);
  return exists ? localBin : "turbo";
});

const streamAndCapture = Effect.fn("TurboRun.streamAndCapture")(function* (
  stream: ReadableStream<Uint8Array> | null,
  target: NodeJS.WriteStream,
  chunks: Array<string>,
) {
  if (stream === null) return false;
  const reader = stream.getReader();
  const decoder = new TextDecoder();

  return yield* Effect.ensuring(
    Effect.gen(function* () {
      let reading = true;
      while (reading) {
        const next = yield* Effect.tryPromise({
          try: () => reader.read(),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));
        if (next === undefined) return false;
        reading = !next.done;
        if (!reading) break;
        const text = decoder.decode(next.value, { stream: true });
        chunks.push(text);
        target.write(text);
      }
      const tail = decoder.decode();
      if (tail.length > 0) {
        chunks.push(tail);
        target.write(tail);
      }
      return true;
    }),
    Effect.sync(() => {
      reader.releaseLock();
    }),
  );
});

const spawnTurboCaptured = Effect.fn("TurboRun.spawnTurboCaptured")(function* (params: {
  readonly turboBin: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}) {
  const proc = yield* Effect.try({
    try: () =>
      Bun.spawn([params.turboBin, "run", ...params.args], {
        cwd: params.cwd,
        env: params.env,
        stdin: "inherit",
        stdout: "pipe",
        stderr: "pipe",
      }),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));

  if (proc === undefined) {
    return { exitCode: 1, output: "", interrupted: true } satisfies CommandExecution;
  }

  let interrupted = false;
  const forwardSigint = () => {
    interrupted = true;
    proc.kill("SIGINT");
  };
  const forwardSigterm = () => {
    interrupted = true;
    proc.kill("SIGTERM");
  };
  process.on("SIGINT", forwardSigint);
  process.on("SIGTERM", forwardSigterm);

  const chunks: Array<string> = [];
  return yield* Effect.ensuring(
    Effect.gen(function* () {
      const [stdoutComplete, stderrComplete] = yield* Effect.all(
        [
          streamAndCapture(proc.stdout, process.stdout, chunks),
          streamAndCapture(proc.stderr, process.stderr, chunks),
        ],
        { concurrency: "unbounded" },
      );
      const exitCode = yield* Effect.tryPromise({
        try: () => proc.exited,
        catch: () => 1,
      }).pipe(Effect.orElseSucceed(() => 1));
      return {
        exitCode,
        output: Arr.join(chunks, ""),
        interrupted: interrupted || proc.signalCode !== null || !stdoutComplete || !stderrComplete,
      } satisfies CommandExecution;
    }),
    Effect.sync(() => {
      process.off("SIGINT", forwardSigint);
      process.off("SIGTERM", forwardSigterm);
    }),
  );
});

const spawnTurboInherited = (params: {
  readonly turboBin: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Effect.Effect<number> =>
  Effect.tryPromise({
    try: () => {
      const proc = Bun.spawn([params.turboBin, "run", ...params.args], {
        cwd: params.cwd,
        env: params.env,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      return proc.exited;
    },
    catch: () => 1,
  }).pipe(Effect.orElseSucceed(() => 1));

export const runTurbo = Effect.fn("TurboRun.runTurbo")(function* (params: {
  readonly argv: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}) {
  const cwd = params.cwd ?? process.cwd();
  const env = params.env ?? process.env;
  const turboBin = yield* resolveTurboBinary(cwd);
  const config = resolveTurboRunConfig({ args: params.argv, env: env satisfies TurboRunEnv });
  const effectiveArgs = withCacheDir({ args: params.argv, cacheDir: config.cacheDir });

  if (!(config.singleflightEnabled && isFlockAvailable())) {
    return yield* spawnTurboInherited({ turboBin, args: effectiveArgs, cwd, env });
  }

  const dryRun = yield* runDryRun({ turboBin, args: effectiveArgs, cwd, env });
  if (dryRun === undefined) {
    return yield* spawnTurboInherited({ turboBin, args: effectiveArgs, cwd, env });
  }

  const plan = analyzeDryRun(dryRun);
  if (!plan.eligible) {
    return yield* spawnTurboInherited({ turboBin, args: effectiveArgs, cwd, env });
  }

  return yield* runWithSingleflight({
    singleflightDir: config.singleflightDir,
    sortedHashes: plan.hashes,
    hasOutputs: plan.hasOutputs,
    runLeader: () => spawnTurboCaptured({ turboBin, args: effectiveArgs, cwd, env }),
    runRestoreFromCache: () => spawnTurboInherited({ turboBin, args: effectiveArgs, cwd, env }),
    writeOutput: (output) => {
      process.stdout.write(output);
    },
  });
});
