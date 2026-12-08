import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { acquireHashLocks } from "./flock";

const SingleflightRecordSchema = Schema.Struct({
  version: Schema.Literal(1),
  committedAtMs: Schema.Finite,
  exitCode: Schema.Finite,
  output: Schema.String,
});

export type SingleflightRecord = typeof SingleflightRecordSchema.Type;

const decodeRecord = Schema.decodeUnknownResult(Schema.fromJsonString(SingleflightRecordSchema));
const encodeRecordResult = Schema.encodeResult(Schema.fromJsonString(SingleflightRecordSchema));

export const invocationKey = (sortedHashes: ReadonlyArray<string>): string => {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(Arr.join(sortedHashes, ","));
  return hasher.digest("hex");
};

export const readFreshRecord = Effect.fn("TurboRun.readFreshRecord")(function* (
  resultsDir: string,
  key: string,
  startedAtMs: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const recordPath = path.join(resultsDir, `${key}.json`);
  const exists = yield* fs.exists(recordPath);
  if (!exists) return;

  const content = yield* fs.readFileString(recordPath).pipe(Effect.orElseSucceed(() => ""));
  const decoded = decodeRecord(content);
  if (Result.isFailure(decoded)) return;
  if (decoded.success.committedAtMs < startedAtMs) return;
  return decoded.success;
});

export const writeRecordAtomically = Effect.fn("TurboRun.writeRecordAtomically")(
  function* (params: {
    readonly resultsDir: string;
    readonly key: string;
    readonly exitCode: number;
    readonly output: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(params.resultsDir, { recursive: true });
    const committedAtMs = yield* Clock.currentTimeMillis;
    const tempPath = path.join(
      params.resultsDir,
      `${params.key}.tmp.${process.pid}.${committedAtMs}`,
    );
    const finalPath = path.join(params.resultsDir, `${params.key}.json`);
    const payload = Result.getOrThrow(
      encodeRecordResult({
        version: 1,
        committedAtMs,
        exitCode: params.exitCode,
        output: params.output,
      }),
    );

    yield* fs.writeFileString(tempPath, payload);
    yield* fs.rename(tempPath, finalPath);
  },
);

export interface CommandExecution {
  readonly exitCode: number;
  readonly output: string;
  readonly interrupted: boolean;
}

export const runWithSingleflight = Effect.fn("TurboRun.runWithSingleflight")(function* (params: {
  readonly singleflightDir: string;
  readonly sortedHashes: ReadonlyArray<string>;
  readonly hasOutputs: boolean;
  readonly runLeader: () => Effect.Effect<CommandExecution>;
  readonly runRestoreFromCache: () => Effect.Effect<number>;
  readonly writeOutput: (output: string) => void;
}) {
  const path = yield* Path.Path;
  const startedAtMs = yield* Clock.currentTimeMillis;
  const lockDir = path.join(params.singleflightDir, "locks");
  const resultsDir = path.join(params.singleflightDir, "results");
  const key = invocationKey(params.sortedHashes);

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* acquireHashLocks(lockDir, params.sortedHashes);
      if (handle === undefined) {
        const direct = yield* params.runLeader();
        return direct.exitCode;
      }

      const fresh = handle.contended
        ? yield* readFreshRecord(resultsDir, key, startedAtMs)
        : undefined;
      if (fresh !== undefined) {
        if (fresh.exitCode === 0 && params.hasOutputs) {
          return yield* params.runRestoreFromCache();
        }
        if (fresh.output.length > 0) {
          params.writeOutput(fresh.output);
        }
        return fresh.exitCode;
      }

      const leaderResult = yield* params.runLeader();
      if (!leaderResult.interrupted) {
        yield* writeRecordAtomically({
          resultsDir,
          key,
          exitCode: leaderResult.exitCode,
          output: leaderResult.output,
        }).pipe(Effect.ignore);
      }
      return leaderResult.exitCode;
    }),
  );
});
