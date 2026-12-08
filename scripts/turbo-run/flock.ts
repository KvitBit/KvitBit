import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Str from "effect/String";

const LOCK_HELPER_SCRIPT = Arr.join(
  [
    "set -e",
    "contended=0",
    'for lockfile in "$@"; do',
    '  exec {fd}>"$lockfile"',
    '  if ! flock -n "$fd"; then',
    "    contended=1",
    '    flock -x "$fd"',
    "  fi",
    "done",
    'printf "LOCKED:%s\\n" "$contended"',
    "read -r _ || true",
  ],
  "\n",
);

export const isFlockAvailable = (): boolean =>
  Bun.which("flock") !== null && Bun.which("bash") !== null;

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
        if (Str.includes("LOCKED:1\n")(buffer)) return { locked: true, contended: true };
        if (Str.includes("LOCKED:0\n")(buffer)) return { locked: true, contended: false };
      }
      return { locked: false, contended: false };
    }),
    Effect.sync(() => {
      reader.releaseLock();
    }),
  );
});

export interface LockHandle {
  readonly contended: boolean;
  readonly release: Effect.Effect<void>;
}

const spawnLockHolder = Effect.fn("TurboRun.spawnLockHolder")(function* (
  lockFiles: ReadonlyArray<string>,
) {
  const proc = yield* Effect.try({
    try: () =>
      Bun.spawn(["bash", "-c", LOCK_HELPER_SCRIPT, "bash", ...lockFiles], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      }),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));

  if (proc === undefined) return;

  const signal = yield* waitForLockedSignal(proc.stdout);
  if (!signal.locked) {
    proc.kill();
    yield* Effect.tryPromise({
      try: () => proc.exited,
      catch: () => undefined,
    }).pipe(Effect.ignore);
    return;
  }

  let released = false;
  return {
    contended: signal.contended,
    release: Effect.gen(function* () {
      if (released) return;
      released = true;
      yield* Effect.tryPromise({
        try: () => Promise.resolve(proc.stdin.end()),
        catch: () => undefined,
      }).pipe(Effect.ignore);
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
