import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Str from "effect/String";

const LOCK_HELPER_SCRIPT = Arr.join(
  [
    "set -e",
    "fd=3",
    'for lockfile in "$@"; do',
    '  eval "exec $fd>\\"$lockfile\\""',
    '  flock -x "$fd"',
    "  fd=$((fd + 1))",
    "done",
    'printf "LOCKED\\n"',
    "read _ || true",
  ],
  "\n",
);

export const isFlockAvailable = (): boolean => Bun.which("flock") !== null;

const waitForLockedSignal = Effect.fn("TurboRun.waitForLockedSignal")(function* (
  stdout: ReadableStream<Uint8Array>,
) {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  return yield* Effect.ensuring(
    Effect.gen(function* () {
      let reading = true;
      while (reading) {
        const chunk = yield* Effect.tryPromise({
          try: () => reader.read(),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));
        if (chunk === undefined || chunk.done) {
          reading = false;
          break;
        }
        buffer += decoder.decode(chunk.value, { stream: true });
        if (Str.includes("LOCKED\n")(buffer)) return true;
      }
      return false;
    }),
    Effect.sync(() => {
      reader.releaseLock();
    }),
  );
});

export interface LockHandle {
  readonly release: Effect.Effect<void>;
}

const spawnLockHolder = Effect.fn("TurboRun.spawnLockHolder")(function* (
  lockFiles: ReadonlyArray<string>,
) {
  const proc = yield* Effect.try({
    try: () =>
      Bun.spawn(["sh", "-c", LOCK_HELPER_SCRIPT, "sh", ...lockFiles], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      }),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));

  if (proc === undefined) return;

  const locked = yield* waitForLockedSignal(proc.stdout);
  if (!locked) {
    proc.kill();
    yield* Effect.tryPromise({
      try: () => proc.exited,
      catch: () => undefined,
    }).pipe(Effect.ignore);
    return;
  }

  let released = false;
  return {
    release: Effect.gen(function* () {
      if (released) return;
      released = true;
      proc.stdin.end();
      yield* Effect.tryPromise({
        try: () => proc.exited,
        catch: () => undefined,
      }).pipe(Effect.ignore);
    }),
  } satisfies LockHandle;
});

export const acquireHashLocks = Effect.fn("TurboRun.acquireHashLocks")(function* (
  lockDir: string,
  sortedHashes: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(lockDir, { recursive: true });
  const lockFiles = Arr.map(sortedHashes, (hash) => path.join(lockDir, `${hash}.lock`));

  return yield* Effect.acquireRelease(spawnLockHolder(lockFiles), (handle) =>
    handle === undefined ? Effect.void : handle.release,
  );
});
