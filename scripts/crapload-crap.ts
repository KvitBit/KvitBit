import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

const reportSchema = Schema.fromJsonString(
  Schema.Struct({
    mode: Schema.Literal("crap"),
    calibrationFactor: Schema.Finite,
    summary: Schema.Struct({ skipped: Schema.Finite }),
    results: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        path: Schema.String,
        score: Schema.Finite,
        coverage: Schema.Finite,
        calibratedComplexity: Schema.Finite,
        ordering: Schema.Finite,
      }),
    ),
  }),
);
const baselineSchema = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    calibrationFactor: Schema.Finite,
    maxScore: Schema.Literal(30),
    entries: Schema.Record(Schema.String, Schema.Struct({ score: Schema.Finite })),
  }),
  { space: 2 },
);

class CraploadError extends Schema.TaggedError<CraploadError, { readonly brand: unique symbol }>()(
  "CraploadError",
  {
    message: Schema.String,
  },
) {}

type ScoredUnit = (typeof reportSchema.Type.results)[number];

// Crapload gives 100% to bodies with no LCOV line records. Use the zero-coverage
// score for those bodies, including units in files absent from LCOV.
export const applyMissingCoverage = (unmeasuredIds: ReadonlySet<string>) =>
  Arr.map((unit: ScoredUnit) => {
    if (!unmeasuredIds.has(unit.id)) return unit;
    const complexity = unit.calibratedComplexity;
    return { ...unit, coverage: 0, score: complexity ** 2 + complexity + unit.ordering };
  });

export const findRegressions =
  (baseline: typeof baselineSchema.Type) => (results: readonly ScoredUnit[]) =>
    Arr.filter(
      results,
      ({ id, score }) => score > (baseline.entries[id]?.score ?? baseline.maxScore),
    );

const analyze = Effect.fn("Crapload.analyze")(function* (lcovPath: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(
      process.execPath,
      [
        "node_modules/crapload/src/cli.ts",
        "--config",
        "crapload.config.json",
        "--coverage",
        lcovPath,
        "--max-score",
        String(Number.MAX_VALUE),
        "--format",
        "json",
      ],
      { stderr: "inherit" },
    ),
  );
  const { exitCode, stdout } = yield* Effect.all(
    { exitCode: child.exitCode, stdout: child.stdout.pipe(Stream.decodeText, Stream.mkString) },
    { concurrency: "unbounded" },
  );
  if (exitCode !== 0) {
    return yield* CraploadError.make({ message: `Crapload exited with code ${exitCode}.` });
  }
  return yield* Schema.decodeEffect(reportSchema)(stdout);
}, Effect.scoped);

const lineHits = /^(?<prefix>DA:\d+,)\d+/gm;

const check = Effect.fn("Crapload.check")(function* (writeBaseline: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const lcovPath = "coverage/lcov.info";
  const lcov = yield* fs.readFileString(lcovPath);
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-crapload-" });
  const zeroHitPath = pathApi.join(temp, "zero-hits.lcov");
  // Zeroing hits preserves the analyzer's body spans. Any unit still reporting
  // 100% after this pass has no DA record in any of its function bodies.
  yield* fs.writeFileString(zeroHitPath, Str.replace(lineHits, "$<prefix>0")(lcov));
  const { actual, zeroHit } = yield* Effect.all(
    { actual: analyze(lcovPath), zeroHit: analyze(zeroHitPath) },
    { concurrency: 2 },
  );
  const unmeasured = new Set(
    Arr.map(
      Arr.filter(zeroHit.results, ({ coverage }) => coverage === 100),
      ({ id }) => id,
    ),
  );
  const results = applyMissingCoverage(unmeasured)(actual.results);
  const sourcePaths = new Set(
    Arr.map(Arr.filter(Str.split("\n")(lcov), Str.startsWith("SF:")), (line) =>
      Str.trimEnd(Str.slice(3)(line)),
    ),
  );
  const scoredPaths = new Set(Arr.map(results, ({ path }) => path));
  const matched = Arr.filter([...scoredPaths], (path) => sourcePaths.has(path)).length;
  const covered = Arr.filter(results, ({ coverage }) => coverage > 0).length;
  if (matched === 0 || covered === 0) {
    return yield* CraploadError.make({
      message: "LCOV contains no usable coverage for scored sources.",
    });
  }

  const baselinePath = "crapload-crap-baseline.json";
  const overLimit = Arr.filter(results, ({ score }) => score > 30);
  if (writeBaseline) {
    const entries = Rec.fromEntries(
      Arr.map(
        Arr.sortWith(overLimit, ({ id }) => id, Order.String),
        ({ id, score }) => [id, { score }] as const,
      ),
    );
    const baseline = {
      schemaVersion: 1 as const,
      calibrationFactor: actual.calibrationFactor,
      maxScore: 30 as const,
      entries,
    };
    const json = yield* Schema.encodeEffect(baselineSchema)(baseline);
    yield* fs.writeFileString(baselinePath, `${json}\n`);
    return;
  }
  const baseline = yield* fs
    .readFileString(baselinePath)
    .pipe(Effect.flatMap(Schema.decodeEffect(baselineSchema)));
  if (baseline.calibrationFactor !== actual.calibrationFactor) {
    return yield* CraploadError.make({
      message: "Baseline and analyzer calibration factors differ.",
    });
  }
  const violations = findRegressions(baseline)(results);
  const peak = Arr.reduce(results, 0, (max, { score }) => Math.max(max, score));
  const report = Arr.join(
    [
      "### Crapload with line coverage",
      "",
      `- Analyzed units: ${results.length} (${actual.summary.skipped} skipped)`,
      `- Coverage-matched files: ${matched} of ${scoredPaths.size} scored files (${sourcePaths.size} LCOV paths)`,
      `- Units without line measurements (scored at 0% coverage): ${unmeasured.size}`,
      `- Measured units with zero line hits: ${results.length - unmeasured.size - covered}`,
      `- Units with positive line coverage: ${covered}`,
      `- CRAP distribution: ${Arr.filter(results, ({ score }) => score <= 10).length} at or below 10, ${Arr.filter(results, ({ score }) => score > 10 && score <= 30).length} above 10 through 30, ${overLimit.length} above 30 (peak ${peak.toFixed(2)})`,
      `- New or regressed violations: ${violations.length}`,
      ...Arr.map(Arr.take(violations, 20), ({ id, score }) => `  - ${id} (${score.toFixed(2)})`),
    ],
    "\n",
  );
  yield* Console.log(report);
  const summaryPath = yield* Config.option(Config.String("GITHUB_STEP_SUMMARY"));
  if (Option.isSome(summaryPath)) {
    yield* fs.writeFileString(summaryPath.value, `${report}\n`, { flag: "a" });
  }
  if (violations.length > 0) {
    return yield* CraploadError.make({ message: "Coverage-aware Crapload budget exceeded." });
  }
}, Effect.scoped);

if (import.meta.main) {
  BunRuntime.runMain(
    check(Bun.argv.includes("--write-baseline")).pipe(Effect.provide(BunServices.layer)),
  );
}
