import { afterEach, describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Path from "effect/Path";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  buildFormalArtifacts,
  checkFormalTasksSync,
  diffFormalArtifacts,
  type FormalManifest,
  replacePrefixedEntries,
  syncFormalTasks,
} from "./generate-formal-tasks";

const encodePrettyJsonResult = Schema.encodeResult(
  Schema.fromJsonString(Schema.Json, { space: 2 }),
);
const encodePrettyJson = Fn.flow(encodePrettyJsonResult, Result.getOrThrow);
const json = (value: Schema.Json): string => `${encodePrettyJson(value)}\n`;

const REPO_ROOT = new URL("../", import.meta.url).pathname;
const tempDirs: Array<string> = [];

const makeTempRepo = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectory({ prefix: "kvitbit-formal-gen-" });
    tempDirs.push(dir);
    for (const [relPath, content] of EffectRecord.toEntries(files)) {
      const absPath = path.join(dir, relPath);
      yield* fs.makeDirectory(path.dirname(absPath), { recursive: true });
      yield* fs.writeFileString(absPath, content);
    }
    return dir;
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

afterEach(() =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const dir of tempDirs.splice(0)) {
      yield* fs.remove(dir, { recursive: true, force: true });
    }
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise),
);

const sampleManifest: FormalManifest = {
  checks: [
    {
      id: "alpha.model",
      kind: "tlc",
      turboSlug: "alpha",
      spec: "formal/alpha/Alpha.tla",
      config: "formal/alpha/Alpha.cfg",
      wideConfig: "formal/alpha/Alpha_wide.cfg",
      mutants: [{ name: "bad", config: "formal/alpha/Alpha_mutant.cfg" }],
      coveredFiles: [{ path: "packages/core/src/b.ts" }, { path: "formal/alpha/Alpha.tla" }],
    },
    {
      id: "alpha.narrow",
      kind: "tlc",
      turboSlug: "alpha-narrow",
      spec: "formal/alpha/Alpha.tla",
      config: "formal/alpha/Alpha_narrow.cfg",
      mutants: [{ name: "bad", config: "formal/alpha/Alpha_mutant.cfg" }],
      coveredFiles: [{ path: "packages/core/src/a.ts" }],
    },
    {
      id: "alpha.replay",
      kind: "replay",
      turboSlug: "alpha",
      replay: ["formal/alpha/alpha.replay.test.ts"],
      turboInputs: ["packages/core/src/**"],
      coveredFiles: [{ path: "packages/core/src/b.ts" }],
    },
    {
      id: "beta.replay",
      kind: "replay",
      turboSlug: "beta",
      needsTlc: true,
      replay: ["formal/beta/beta.replay.test.ts"],
      turboInputs: ["formal/beta/Beta.tla", "packages/ui-port/src/**", "!**/*.md"],
      coveredFiles: [{ path: "packages/ui-port/src/local.ts" }],
    },
    {
      id: "gamma.exhaustive",
      kind: "exhaustive",
      coveredFiles: [{ path: "packages/domain/src/money.ts" }],
    },
    {
      id: "delta.blocked",
      kind: "tlc",
      status: "blocked",
      spec: "formal/delta/Delta.tla",
      config: "formal/delta/Delta.cfg",
      coveredFiles: [{ path: "packages/domain/src/blocked.ts" }],
    },
  ],
};

describe("generate-formal-tasks", () => {
  test("derives tasks, scripts, digests, wide tasks, and TLC env deterministically", () => {
    const result = buildFormalArtifacts(sampleManifest);
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isFailure(result)) return;

    const { tasks, scripts } = result.success;

    expect(tasks["//#formal:digests"]).toEqual({
      inputs: [
        "formal/**",
        "!formal/.cache/**",
        "!formal/*.tsbuildinfo",
        "packages/core/src/a.ts",
        "packages/core/src/b.ts",
        "packages/domain/src/blocked.ts",
        "packages/domain/src/money.ts",
        "packages/ui-port/src/local.ts",
      ],
      outputs: [],
    });

    expect(tasks["//#formal:tlc:alpha"]).toEqual({
      inputs: [
        "formal/run-formal.ts",
        "formal/toolchain/**",
        "formal/manifest.json",
        "formal/alpha/Alpha.tla",
        "formal/alpha/Alpha.cfg",
        "formal/alpha/Alpha_mutant.cfg",
      ],
      passThroughEnv: ["JAVA_HOME"],
      env: ["FORMAL_JAVA", "TLA2TOOLS"],
      outputs: [],
    });

    expect(tasks["//#formal:wide:alpha"]).toEqual({
      inputs: [
        "formal/run-formal.ts",
        "formal/toolchain/**",
        "formal/manifest.json",
        "formal/alpha/Alpha.tla",
        "formal/alpha/Alpha_wide.cfg",
        "formal/alpha/Alpha_mutant.cfg",
      ],
      passThroughEnv: ["JAVA_HOME"],
      env: ["FORMAL_JAVA", "TLA2TOOLS"],
      outputs: [],
    });

    expect(tasks["//#formal:replay:alpha"]).toEqual({
      inputs: [
        "formal/run-formal.ts",
        "formal/manifest.json",
        "formal/alpha/alpha.replay.test.ts",
        "packages/core/src/**",
      ],
      outputs: [],
    });

    expect(tasks["//#formal:replay:beta"]).toEqual({
      inputs: [
        "formal/run-formal.ts",
        "formal/toolchain/**",
        "formal/manifest.json",
        "formal/beta/beta.replay.test.ts",
        "formal/beta/Beta.tla",
        "packages/ui-port/src/**",
        "!**/*.md",
      ],
      passThroughEnv: ["JAVA_HOME"],
      env: ["FORMAL_JAVA", "TLA2TOOLS"],
      outputs: [],
    });

    expect(tasks["//#formal:all"]).toEqual({
      dependsOn: [
        "//#formal:selftest",
        "//#formal:digests",
        "//#formal:tlc:alpha",
        "//#formal:tlc:alpha-narrow",
        "//#formal:replay:alpha",
        "//#formal:replay:beta",
      ],
      cache: false,
    });

    expect(tasks["//#formal:wide"]).toEqual({
      dependsOn: [
        "//#formal:selftest",
        "//#formal:digests",
        "//#formal:wide:alpha",
        "//#formal:tlc:alpha-narrow",
        "//#formal:replay:alpha",
        "//#formal:replay:beta",
      ],
      cache: false,
    });

    expect(scripts).toEqual({
      "formal:selftest": "bun formal/run-formal.ts --selftest",
      "formal:digests": "bun formal/run-formal.ts --check-digests",
      "formal:tlc:alpha": "bun formal/run-formal.ts --only alpha.model",
      "formal:tlc:alpha-narrow": "bun formal/run-formal.ts --only alpha.narrow",
      "formal:replay:alpha": "bun formal/run-formal.ts --only alpha.replay",
      "formal:replay:beta": "bun formal/run-formal.ts --only beta.replay",
      "formal:all": ":",
      "formal:wide:alpha": "bun formal/run-formal.ts --wide --only alpha.model",
      "formal:wide": ":",
    });
  });

  test("rejects missing, invalid, or duplicate turboSlug on active runner checks", () => {
    const missing = buildFormalArtifacts({
      checks: [{ id: "no.slug", kind: "tlc", spec: "a.tla", config: "a.cfg" }],
    });
    expect(Result.isFailure(missing)).toBe(true);

    const invalid = buildFormalArtifacts({
      checks: [{ id: "bad.slug", kind: "tlc", turboSlug: "Bad_Slug" }],
    });
    expect(Result.isFailure(invalid)).toBe(true);

    const duplicate = buildFormalArtifacts({
      checks: [
        { id: "first", kind: "tlc", turboSlug: "dup" },
        { id: "second", kind: "tlc", turboSlug: "dup" },
      ],
    });
    expect(Result.isFailure(duplicate)).toBe(true);
  });

  test("preserves non-formal entries in order while replacing prefixed entries", () => {
    const merged = replacePrefixedEntries({
      existing: {
        before: "keep-before",
        "formal:stale": "old",
        "formal:tlc:old": "old",
        "verify:formal": "bun scripts/verify-formal.ts",
        "formal:trailing-stale": "old",
        after: "keep-after",
      },
      prefix: "formal:",
      generated: {
        "formal:selftest": "bun formal/run-formal.ts --selftest",
        "formal:all": ":",
      },
    });

    expect(EffectRecord.keys(merged)).toEqual([
      "before",
      "formal:selftest",
      "formal:all",
      "verify:formal",
      "after",
    ]);
  });

  test("syncs a synthetic repo idempotently and detects task, script, and order drift", async () => {
    const dir = await makeTempRepo({
      "formal/manifest.json": json(sampleManifest),
      "package.json": json({
        name: "fixture",
        private: true,
        scripts: {
          lint: "biome check .",
          "formal:stale": "bun formal/run-formal.ts --only stale",
          test: "bun test",
        },
      }),
      "turbo.json": json({
        tasks: {
          lint: { outputs: [] },
          "//#formal:stale": { inputs: ["formal/manifest.json"], outputs: [] },
          test: { outputs: [] },
        },
      }),
    });

    const initialDrift = await checkFormalTasksSync(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(initialDrift.length).toBeGreaterThan(0);
    expect(initialDrift).toContain(
      'turbo.json tasks: unexpected "//#formal:stale" (not in formal/manifest.json)',
    );
    expect(initialDrift).toContain(
      'package.json scripts: unexpected "formal:stale" (not in formal/manifest.json)',
    );

    const firstSync = await syncFormalTasks(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(firstSync).toEqual({ changed: true });

    const afterSyncDrift = await checkFormalTasksSync(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(afterSyncDrift).toEqual([]);

    const secondSync = await syncFormalTasks(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(secondSync).toEqual({ changed: false });

    const expected = Result.getOrThrow(buildFormalArtifacts(sampleManifest));
    const reorderedScripts: Record<string, string> = {};
    for (const key of [...EffectRecord.keys(expected.scripts)].reverse()) {
      reorderedScripts[key] = expected.scripts[key] ?? "";
    }
    expect(
      diffFormalArtifacts({
        expected,
        actualTasks: expected.tasks,
        actualScripts: reorderedScripts,
      }),
    ).toEqual(["package.json scripts: key order differs from formal/manifest.json"]);
  });

  test("repository turbo.json and package.json match formal/manifest.json", async () => {
    const issues = await checkFormalTasksSync(REPO_ROOT).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(issues).toEqual([]);
  });

  test("CLI rejects unknown arguments with exit code 2", async () => {
    const proc = Bun.spawn(["bun", "scripts/generate-formal-tasks.ts", "--bogus"], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("Unknown argument");
  });
});
