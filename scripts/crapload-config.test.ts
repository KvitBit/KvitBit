import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { transformEtsx } from "@kvitbit/effect-ui-jsx";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import { checkPinnedBunVersion, isFileRecord, mapEtsxLineHits, pinnedBunVersion } from "./coverage";
import { applyMissingCoverage, findRegressions } from "./crapload-crap";

const readReport = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      mode: Schema.Literal("static"),
      summary: Schema.Struct({ thresholds: Schema.Struct({ maxComplexity: Schema.Literal(15) }) }),
      results: Schema.Array(Schema.Struct({ path: Schema.String, name: Schema.String })),
    }),
  ),
);

test("Crapload scores production units and skips colocated test support", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = path.resolve(import.meta.dir, "..");
    const production = "apps/mobile/src/features/expenses/model.ts";
    const jsxProduction = "apps/web/src/app/shell.etsx";
    const fixtures = [
      "apps/mobile/src/features/documents/test-ui-shim.tsx",
      "apps/mobile/src/features/expenses/capture-shell-fixture.tsx",
      "apps/mobile/src/features/expenses/expenses-probe.tsx",
      "apps/mobile/src/features/reports/test-probe.tsx",
      "apps/mobile/src/features/test-probes.tsx",
      "apps/mobile/src/platform/transfer/testing.ts",
      "apps/mobile/src/updates/expo-updates-stand-in.ts",
      "packages/core/src/modules/documents/fakes.ts",
    ];
    for (const fixture of fixtures) {
      const exists = yield* fs.exists(path.join(root, fixture));
      expect(exists, fixture).toBe(true);
    }

    const child = yield* spawner.spawn(
      ChildProcess.make(
        process.execPath,
        [
          "node_modules/crapload/src/cli.ts",
          "--config",
          "crapload.config.json",
          "--no-coverage",
          "--format",
          "json",
          production,
          jsxProduction,
          ...fixtures,
        ],
        { cwd: root, stderr: "inherit" },
      ),
    );
    const { exitCode, stdout } = yield* Effect.all(
      { exitCode: child.exitCode, stdout: child.stdout.pipe(Stream.decodeText, Stream.mkString) },
      { concurrency: "unbounded" },
    );
    expect(Number(exitCode)).toBe(0);
    const { results } = yield* readReport(stdout);
    expect(results).toContainEqual({ path: production, name: "filterExpenses" });
    expect(results).toContainEqual({ path: jsxProduction, name: "workspaceMenuItem" });
    expect(new Set(Arr.map(results, (unit) => unit.path))).toEqual(
      new Set([production, jsxProduction]),
    );
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("coverage drops LCOV records for modules a test loaded from a data URL", () => {
  const record = (source: string) =>
    Arr.join(["TN:", `SF:${source}`, "DA:1,1", "LF:1", "LH:1"], "\n");
  expect(isFileRecord(record("data:text/javascript;base64,aW1w/b3J0"))).toBe(false);
  expect(isFileRecord(record("src/webhook/sign.ts"))).toBe(true);
  expect(isFileRecord(record("../api-contract/src/docs/pages/webhooks.ts"))).toBe(true);
  expect(isFileRecord(record("C:\\repo\\src\\sign.ts"))).toBe(true);
});

test("coverage enforces the pinned Bun version from packageManager", () => {
  expect(pinnedBunVersion("bun@1.4.2")).toEqual(Option.some("1.4.2"));
  expect(pinnedBunVersion("bun@1.4.2+sha512.abc")).toEqual(Option.some("1.4.2"));
  expect(pinnedBunVersion("pnpm@9.0.0")).toEqual(Option.none());
  expect(pinnedBunVersion(undefined)).toEqual(Option.none());

  expect(
    checkPinnedBunVersion({ actual: "1.4.2", packageManager: "bun@1.4.2" }).pipe(
      Effect.exit,
      Effect.runSync,
    )._tag,
  ).toBe("Success");
  expect(
    checkPinnedBunVersion({ actual: "1.4.4", packageManager: undefined }).pipe(
      Effect.exit,
      Effect.runSync,
    )._tag,
  ).toBe("Success");

  const mismatch = checkPinnedBunVersion({
    actual: "1.4.4",
    packageManager: "bun@1.4.2",
  }).pipe(Effect.flip, Effect.runSync);
  expect(mismatch.message).toContain("Bun 1.4.2");
  expect(mismatch.message).toContain("Bun 1.4.4");
});

test("projects Bun's generated JSX coverage onto the original source lines", () => {
  const file = "view.etsx";
  const source = Arr.join(
    [
      "const render = (h: unknown) => <div",
      '  class="panel"',
      "/>;",
      "",
      "export const measured = () => 42;",
      "export const missed = () => 0;",
    ],
    "\n",
  );
  const lines = Str.split("\n")(transformEtsx(source, { fileName: file }).text);
  const first =
    Option.getOrElse(Arr.findFirstIndex(lines, Str.includes("export const measured")), () => -1) +
    1;
  const second =
    Option.getOrElse(Arr.findFirstIndex(lines, Str.includes("export const missed")), () => -1) + 1;
  expect(first).toBeGreaterThan(0);
  expect(first).not.toBe(5);
  expect(second).toBeGreaterThan(0);
  expect(
    mapEtsxLineHits({
      source,
      fileName: file,
      hits: new Map([
        [first, 2],
        [second, 0],
      ]),
    }),
  ).toEqual(
    new Map([
      [5, 2],
      [6, 0],
    ]),
  );
});

test("Crapload scores sources absent from LCOV at zero coverage and rejects any regression", () => {
  const unit = {
    id: "apps/example.ts::plan",
    path: "apps/example.ts",
    score: 6,
    coverage: 100,
    calibratedComplexity: 6,
    ordering: 0,
  };
  const uncovered = applyMissingCoverage(new Set([unit.id]))([unit]);
  expect(uncovered).toEqual([{ ...unit, coverage: 0, score: 42 }]);
  expect(applyMissingCoverage(new Set())([unit])).toEqual([unit]);
  expect(
    findRegressions({ schemaVersion: 1, calibrationFactor: 1, maxScore: 30, entries: {} })(
      uncovered,
    ),
  ).toEqual(uncovered);
  expect(
    findRegressions({
      schemaVersion: 1,
      calibrationFactor: 1,
      maxScore: 30,
      entries: { [unit.id]: { score: 42 } },
    })(uncovered),
  ).toEqual([]);
  expect(
    findRegressions({
      schemaVersion: 1,
      calibrationFactor: 1,
      maxScore: 30,
      entries: { [unit.id]: { score: 41.9999 } },
    })(uncovered),
  ).toEqual(uncovered);
});

test(
  "the coverage gate distinguishes zero hits from no body line records",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const repo = path.resolve(import.meta.dir, "..");
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-crap-test-" });
      const write = (name: string, contents: string) =>
        fs.writeFileString(path.join(root, name), contents);
      yield* fs.symlink(path.join(repo, "node_modules"), path.join(root, "node_modules"));
      yield* fs.makeDirectory(path.join(root, "coverage"));
      yield* write("crapload.config.json", '{"include":["*.ts"]}');
      yield* write(
        "fixture.ts",
        Arr.join(
          [
            "export function measured() {",
            "  return 1;",
            "}",
            "export function zeroHits() {",
            "  return 2;",
            "}",
            "export function unmeasured() {",
            "  return 3;",
            "}",
          ],
          "\n",
        ),
      );
      const run = Effect.fn(function* (createBaseline: boolean) {
        const child = yield* spawner.spawn(
          ChildProcess.make(
            process.execPath,
            [
              path.join(repo, "scripts/crapload-crap.ts"),
              ...(createBaseline ? ["--write-baseline"] : []),
            ],
            {
              cwd: root,
            },
          ),
        );
        return yield* Effect.all(
          {
            code: child.exitCode,
            output: child.all.pipe(Stream.decodeText, Stream.mkString),
          },
          { concurrency: "unbounded" },
        );
      }, Effect.scoped);
      yield* write("coverage/lcov.info", "SF:fixture.ts\nDA:2,1\nDA:5,0\nend_of_record\n");
      expect(Number((yield* run(true)).code)).toBe(0);
      const checked = yield* run(false);
      expect(Number(checked.code)).toBe(0);
      expect(checked.output).toContain(
        "Units without line measurements (scored at 0% coverage): 1",
      );
      expect(checked.output).toContain("Measured units with zero line hits: 1");
      expect(checked.output).toContain("Units with positive line coverage: 1");

      yield* fs.remove(path.join(root, "coverage/lcov.info"));
      const missing = yield* run(false);
      expect(Number(missing.code)).toBe(1);
      expect(missing.output).toContain("NotFound: FileSystem.readFile (coverage/lcov.info)");

      yield* write("coverage/lcov.info", "");
      const empty = yield* run(false);
      expect(Number(empty.code)).toBe(1);
      expect(empty.output).toContain("LCOV contains no usable coverage for scored sources.");

      yield* write("coverage/lcov.info", "SF:fixture.ts\nDA:bad\nend_of_record\n");
      const rejected = yield* run(false);
      expect(Number(rejected.code)).toBe(1);
      expect(rejected.output).toContain("invalid line record");
      expect(rejected.output).toContain("Crapload exited with code");
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise),
  15_000,
);
