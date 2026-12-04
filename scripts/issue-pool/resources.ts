import { availableParallelism, loadavg } from "node:os";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { runCommand } from "./command";
import { PoolError } from "./pool";

interface Limits {
  memoryMiB: number;
  diskMiB: number;
  loadPercent: number;
  maxWorkers: number;
}

const positiveInteger = /^[1-9][0-9]*$/;
const availableMemory = /^MemAvailable:\s+(\d+) kB$/m;
const freeDisk = /^\S+\s+\d+\s+\d+\s+(\d+)\s+\d+%\s/m;
const encodeLog = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const readThreshold = Effect.fn("IssuePool.readThreshold")(function* (
  flag: string,
  value: string,
) {
  const number = Number(value);
  if (!(positiveInteger.test(value) && Number.isSafeInteger(number))) {
    return yield* PoolError.make({ message: `--${flag} must be a positive integer` });
  }
  return number;
});

const measure = Effect.fn("IssuePool.measureHost")(function* (worktrees: string) {
  const fs = yield* FileSystem.FileSystem;
  const meminfo = yield* fs.readFileString("/proc/meminfo");
  const memoryMiB = Number(availableMemory.exec(meminfo)?.[1]) / 1024;
  if (!Number.isFinite(memoryMiB)) {
    return yield* PoolError.make({ message: "Missing MemAvailable in /proc/meminfo" });
  }
  const disk = yield* runCommand({ executable: "df", args: ["-Pk", "--", worktrees] });
  const diskMiB = Number(freeDisk.exec(disk)?.[1]) / 1024;
  if (!Number.isFinite(diskMiB)) {
    return yield* PoolError.make({ message: "Missing available space on the T3 worktree volume" });
  }
  return {
    memoryMiB,
    diskMiB,
    loadPercent: (100 * (loadavg()[0] ?? Number.POSITIVE_INFINITY)) / availableParallelism(),
  };
});

export const admission = ({
  worktrees,
  limits,
  existingWorkers,
}: {
  worktrees: string;
  limits: Limits;
  existingWorkers: Effect.Effect<ReadonlyArray<{ id: string }>, PoolError>;
}) =>
  Effect.fn("IssuePool.admission")(function* (
    issue: number,
    attempts: number,
    startedThreads: ReadonlySet<string>,
  ) {
    const workers = yield* existingWorkers;
    // Count starts immediately, even before T3 publishes the corresponding run.
    const active = Arr.filter(workers, ({ id }) => !startedThreads.has(id)).length + attempts;
    const host = yield* measure(worktrees).pipe(
      Effect.mapError(() => PoolError.make({ message: "Unable to measure host resources" })),
    );
    const checks = [
      { reason: "worker limit", crossed: active >= limits.maxWorkers },
      { reason: "memory", crossed: host.memoryMiB < limits.memoryMiB },
      { reason: "load", crossed: host.loadPercent >= limits.loadPercent },
      { reason: "disk", crossed: host.diskMiB < limits.diskMiB },
    ];
    const blocked = Arr.map(
      Arr.filter(checks, ({ crossed }) => crossed),
      ({ reason }) => reason,
    );
    const log = yield* encodeLog({ issue, active, host, limits, blocked }).pipe(
      Effect.mapError(() => PoolError.make({ message: "Unable to encode admission decision" })),
    );
    process.stderr.write(`issue-pool admission ${log}\n`);
    return blocked.length === 0;
  });
