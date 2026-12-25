import { afterEach, describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Path from "effect/Path";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import turbo from "../../turbo.json" with { type: "json" };
import {
  checkFormalManifestCoverage,
  checkRootScriptTests,
  checkScriptCachePolicy,
  checkTurboCacheGraph,
  checkTurboInputsExist,
  checkWorkspaceTestCoverage,
  formatGuardReport,
  matchesTurboInputs,
  parseBunTestTargets,
} from "./check";
import { expandBraces } from "./match";

const encodePrettyJsonValue = Schema.encodeResult(
  Schema.fromJsonString(Schema.Unknown, { space: 2 }),
);
const encodePrettyJson = Fn.flow(encodePrettyJsonValue, Result.getOrThrow);

const REPO_ROOT = new URL("../../", import.meta.url).pathname;

const tempDirs: Array<string> = [];

const makeTempRepo = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectory({ prefix: "kvitbit-turbo-guard-" });
    tempDirs.push(dir);
    for (const [relPath, content] of EffectRecord.toEntries(files)) {
      const absPath = path.join(dir, relPath);
      yield* fs.makeDirectory(path.dirname(absPath), { recursive: true });
      yield* fs.writeFileString(absPath, content);
    }
    return dir;
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

const json = (value: Schema.Json): string => `${encodePrettyJson(value)}\n`;

const baseFixture = (): Record<string, string> => ({
  "package.json": json({
    name: "fixture",
    private: true,
    workspaces: ["packages/*"],
    scripts: {
      test: "bun scripts/turbo-run.ts test:suite //#test:scripts",
      "test:scripts": "bun test scripts/demo",
      "formal:selftest": "bun formal/run-formal.ts --selftest",
      "formal:digests": "bun formal/run-formal.ts --check-digests",
      "formal:tlc:model": "bun formal/run-formal.ts --only demo.model",
      "formal:wide:model": "bun formal/run-formal.ts --wide --only demo.model",
      "formal:replay:model": "bun formal/run-formal.ts --only demo.replay",
    },
  }),
  "turbo.json": json({
    tasks: {
      test: {
        inputs: ["$TURBO_DEFAULT$"],
        outputs: [],
      },
      "test:suite": {
        dependsOn: ["test"],
        cache: false,
      },
      "//#test:scripts": {
        inputs: ["scripts/demo/**"],
        outputs: [],
      },
      "//#formal:selftest": {
        inputs: ["formal/run-formal.ts", "formal/manifest.json"],
        outputs: [],
      },
      "//#formal:digests": {
        inputs: ["formal/run-formal.ts", "formal/manifest.json", "packages/alpha/src/**"],
        outputs: [],
      },
      "//#formal:tlc:model": {
        inputs: [
          "formal/run-formal.ts",
          "formal/manifest.json",
          "formal/demo/*.tla",
          "formal/demo/*.cfg",
        ],
        outputs: [],
      },
      "//#formal:wide:model": {
        inputs: [
          "formal/run-formal.ts",
          "formal/manifest.json",
          "formal/demo/*.tla",
          "formal/demo/*.cfg",
        ],
        outputs: [],
      },
      "//#formal:replay:model": {
        inputs: ["formal/run-formal.ts", "formal/manifest.json", "formal/demo/demo.replay.test.ts"],
        outputs: [],
      },
      "//#formal:all": {
        dependsOn: [
          "//#formal:selftest",
          "//#formal:digests",
          "//#formal:tlc:model",
          "//#formal:replay:model",
        ],
        cache: false,
      },
      "//#formal:wide": {
        dependsOn: [
          "//#formal:selftest",
          "//#formal:digests",
          "//#formal:wide:model",
          "//#formal:replay:model",
        ],
        cache: false,
      },
    },
  }),
  "formal/manifest.json": json({
    schemaVersion: 1,
    checks: [
      {
        id: "demo.model",
        kind: "tlc",
        spec: "formal/demo/Demo.tla",
        config: "formal/demo/Demo.cfg",
        wideConfig: "formal/demo/Demo_wide.cfg",
        mutants: [{ name: "m1", config: "formal/demo/Demo_mutant.cfg" }],
        coveredFiles: [{ path: "packages/alpha/src/core.ts" }],
      },
      {
        id: "demo.replay",
        kind: "replay",
        replay: ["formal/demo/demo.replay.test.ts"],
        coveredFiles: [{ path: "packages/alpha/src/core.ts" }],
      },
    ],
  }),
  "packages/alpha/package.json": json({
    name: "@fixture/alpha",
    scripts: {
      "test:suite": ":",
      "test:a": "bun test test/a.test.ts",
      "test:b": "bun test test/sub",
    },
  }),
  "packages/alpha/turbo.json": json({
    extends: ["//"],
    tasks: {
      "test:suite": {
        dependsOn: ["test:a", "test:b"],
        cache: false,
      },
      "test:a": {
        inputs: ["package.json", "src/**", "test/a.test.ts"],
        outputs: [],
      },
      "test:b": {
        inputs: ["package.json", "src/**", "test/sub/**"],
        outputs: [],
      },
    },
  }),
  "packages/alpha/test/a.test.ts": "export {};\n",
  "packages/alpha/test/sub/b.test.ts": "export {};\n",
  "packages/alpha/e2e/browser.spec.ts": "export {};\n",
  "packages/alpha/test/db.integration.ts": "export {};\n",
  "packages/alpha/test/lock.contention.ts": "export {};\n",
  "scripts/demo/demo.test.ts": "export {};\n",
  "packages/alpha/src/core.ts": "export {};\n",
  "formal/run-formal.ts": "export {};\n",
  "formal/demo/Demo.tla": "---- MODULE Demo ----\n====\n",
  "formal/demo/Demo.cfg": "\n",
  "formal/demo/demo.replay.test.ts": "export {};\n",
});

afterEach(() =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const dir of tempDirs.splice(0)) {
      yield* fs.remove(dir, { recursive: true, force: true });
    }
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise),
);

describe("repository turbo cache graph", () => {
  test("scripts typechecking stays uncached while imports cross package boundaries", () => {
    expect(turbo.tasks["//#typecheck:scripts"].cache).toBe(false);
  });

  test("covers every workspace unit test, root script test, and active formal check without drift", async () => {
    const report = await checkTurboCacheGraph(REPO_ROOT).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );

    expect(report.stats.workspacesChecked).toBeGreaterThan(0);
    expect(report.stats.workspaceTestFiles).toBeGreaterThan(0);
    expect(report.stats.rootScriptTestFiles).toBeGreaterThan(0);
    expect(report.stats.formalChecksChecked).toBeGreaterThan(0);
    expect(report.stats.formalCoveredFilesChecked).toBeGreaterThan(0);
    expect(report.stats.turboInputsChecked).toBeGreaterThan(0);
    expect(report.issues, formatGuardReport(report)).toEqual([]);
  });
});

describe("helpers", () => {
  test("parseBunTestTargets handles flags, values, and positional paths", () => {
    expect(parseBunTestTargets("bun test --pass-with-no-tests")).toEqual({ kind: "all" });
    expect(
      parseBunTestTargets("bun test --cwd packages/core --timeout 5000 ./test/a.test.ts test/sub/"),
    ).toEqual({
      kind: "targets",
      cwd: "packages/core",
      targets: ["test/a.test.ts", "test/sub"],
    });
    expect(parseBunTestTargets("vitest run")).toMatchObject({ kind: "invalid" });
  });

  test("parseBunTestTargets accepts leading environment assignments", () => {
    expect(
      parseBunTestTargets(
        'BUN_JSC_useFTLJIT=false LABEL="stack tests" bun test test/stack.test.ts',
      ),
    ).toEqual({ kind: "targets", targets: ["test/stack.test.ts"] });
    expect(parseBunTestTargets("MODE=test;true bun test test/stack.test.ts")).toMatchObject({
      kind: "invalid",
    });
    expect(parseBunTestTargets("MODE=test vitest run")).toMatchObject({ kind: "invalid" });
  });

  test("matchesTurboInputs respects $TURBO_DEFAULT$, negations, and $TURBO_ROOT$", () => {
    expect(
      matchesTurboInputs(
        "test/public/altcha.test.ts",
        ["test/public/**", "!test/public/altcha.test.ts"],
        {
          isRoot: false,
        },
      ),
    ).toBe(false);
    expect(
      matchesTurboInputs(
        "test/public/other.test.ts",
        ["test/public/**", "!test/public/altcha.test.ts"],
        {
          isRoot: false,
        },
      ),
    ).toBe(true);
    expect(
      matchesTurboInputs("packages/core/src/a.ts", ["$TURBO_ROOT$/packages/core/src/**"], {
        isRoot: true,
      }),
    ).toBe(true);
    expect(
      matchesTurboInputs("packages/core/src/a.ts", ["$TURBO_ROOT$/packages/core/src/**"], {
        isRoot: false,
      }),
    ).toBe(false);
  });
});

describe("turbo input existence", () => {
  test("expandBraces splits each brace group into separate patterns", () => {
    expect(expandBraces("src/{a.ts,b.tsx}")).toEqual(["src/a.ts", "src/b.tsx"]);
    expect(expandBraces("{x,y}/*.{test,spec}.*")).toEqual([
      "x/*.test.*",
      "x/*.spec.*",
      "y/*.test.*",
      "y/*.spec.*",
    ]);
    expect(expandBraces("plain.ts")).toEqual(["plain.ts"]);
  });

  test("flags inputs left behind by a move and missing brace alternatives", async () => {
    const files = baseFixture();
    files["turbo.json"] = json({
      tasks: {
        test: { inputs: ["$TURBO_DEFAULT$", "src/**", "!**/*.md"], outputs: [] },
        lint: { inputs: ["$TURBO_ROOT$/biome.jsonc", "nowhere/**"], outputs: [] },
        "//#test:scripts": {
          inputs: [
            "scripts/demo/**",
            "infra/old/moved.ts",
            "packages/alpha/src/{core.ts,gone.ts}",
            "packages/**/*.{test,spec}.*",
            "packages/**/*.snap",
            "vendor/**",
            "!never/**",
          ],
          outputs: [],
        },
      },
    });
    files["biome.jsonc"] = "{}\n";
    files["vendor/node_modules/dep/index.js"] = "\n";
    files["packages/alpha/turbo.json"] = json({
      tasks: { "test:a": { inputs: ["test/a.test.ts", "$TURBO_ROOT$/missing.json"], outputs: [] } },
    });
    const dir = await makeTempRepo(files);

    const result = await checkTurboInputsExist(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );

    expect(Arr.map(result.issues, (issue) => issue.message)).toEqual([
      'turbo.json lint: input "nowhere/**" matches no files',
      'turbo.json //#test:scripts: input "infra/old/moved.ts" matches no files',
      'turbo.json //#test:scripts: input "packages/alpha/src/{core.ts,gone.ts}" names missing file "packages/alpha/src/gone.ts"',
      'turbo.json //#test:scripts: input "packages/**/*.snap" matches no files',
      'turbo.json //#test:scripts: input "vendor/**" matches no files',
      'packages/alpha/turbo.json test:a: input "$TURBO_ROOT$/missing.json" matches no files',
    ]);
    expect(result.turboInputsChecked).toBe(11);
  });
});

describe("drift detection on synthetic fixtures", () => {
  test("passes a clean fixture while ignoring e2e, integration, and contention suites", async () => {
    const dir = await makeTempRepo(baseFixture());
    const report = await checkTurboCacheGraph(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(report.issues, formatGuardReport(report)).toEqual([]);
  });

  test("catches an uncovered unit test file in a workspace", async () => {
    const files = baseFixture();
    files["packages/alpha/test/orphan.test.ts"] = "export {};\n";
    const dir = await makeTempRepo(files);

    const result = await checkWorkspaceTestCoverage(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(result.issues).toEqual([
      {
        scope: "workspace-tests",
        message:
          'packages/alpha: unit test "test/orphan.test.ts" is not covered by any task in test:suite (test:a, test:b)',
      },
    ]);
  });

  test("catches duplicate test coverage across two tasks in test:suite", async () => {
    const files = baseFixture();
    files["packages/alpha/package.json"] = json({
      name: "@fixture/alpha",
      scripts: {
        "test:suite": ":",
        "test:a": "bun test test/a.test.ts test/sub/b.test.ts",
        "test:b": "bun test test/sub",
      },
    });
    files["packages/alpha/turbo.json"] = json({
      extends: ["//"],
      tasks: {
        "test:suite": { dependsOn: ["test:a", "test:b"], cache: false },
        "test:a": { inputs: ["package.json", "test/**"], outputs: [] },
        "test:b": { inputs: ["package.json", "test/sub/**"], outputs: [] },
      },
    });
    const dir = await makeTempRepo(files);

    const result = await checkWorkspaceTestCoverage(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(result.issues).toContainEqual({
      scope: "workspace-tests",
      message:
        'packages/alpha: unit test "test/sub/b.test.ts" is covered by multiple tasks in test:suite (test:a, test:b)',
    });
  });

  test("catches a test file executed by package.json but missing from turbo.json inputs", async () => {
    const files = baseFixture();
    files["packages/alpha/turbo.json"] = json({
      extends: ["//"],
      tasks: {
        "test:suite": { dependsOn: ["test:a", "test:b"], cache: false },
        "test:a": { inputs: ["package.json", "src/**"], outputs: [] },
        "test:b": { inputs: ["package.json", "src/**", "test/sub/**"], outputs: [] },
      },
    });
    const dir = await makeTempRepo(files);

    const result = await checkWorkspaceTestCoverage(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(result.issues).toContainEqual({
      scope: "workspace-tests",
      message:
        'packages/alpha#test:a: executes "test/a.test.ts", which is not matched by its turbo.json inputs',
    });
  });

  test("catches an uncovered unit test under scripts/", async () => {
    const files = baseFixture();
    files["scripts/other/unwired.test.ts"] = "export {};\n";
    const dir = await makeTempRepo(files);

    const result = await checkRootScriptTests(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(result.issues).toContainEqual({
      scope: "root-script-tests",
      message:
        'scripts unit test "scripts/other/unwired.test.ts" is not covered by any //#task in root package.json "test" script',
    });
  });

  test("accepts root script targets outside scripts/ only when turbo inputs cover them", async () => {
    const run = async (inputs: ReadonlyArray<string>) => {
      const dir = await makeTempRepo({
        "package.json": json({
          name: "fixture",
          private: true,
          scripts: {
            test: "turbo run //#test:scripts",
            "test:scripts": "bun test scripts/demo e2e/helpers/a.test.ts",
          },
        }),
        "turbo.json": json({ tasks: { "//#test:scripts": { inputs, outputs: [] } } }),
        "scripts/demo/a.test.ts": "export {};\n",
        "e2e/helpers/a.test.ts": "export {};\n",
      });
      return checkRootScriptTests(dir).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
    };

    expect((await run(["scripts/demo/**", "e2e/helpers/**"])).issues).toEqual([]);
    expect((await run(["scripts/demo/**"])).issues).toEqual([
      {
        scope: "root-script-tests",
        message:
          '//#test:scripts: executes "e2e/helpers/a.test.ts", which is not matched by its turbo.json inputs',
      },
    ]);
  });

  test("catches missing TLC/replay checks, missing wide tasks, stale tasks, and missing digest inputs", async () => {
    const files = baseFixture();
    files["formal/manifest.json"] = json({
      schemaVersion: 1,
      checks: [
        {
          id: "demo.model",
          kind: "tlc",
          spec: "formal/demo/Demo.tla",
          config: "formal/demo/Demo.cfg",
          wideConfig: "formal/demo/Demo_wide.cfg",
          mutants: [{ name: "m1", config: "formal/demo/Demo_mutant.cfg" }],
          coveredFiles: [{ path: "packages/alpha/src/core.ts" }],
        },
        {
          id: "new.model",
          kind: "tlc",
          spec: "formal/new/New.tla",
          config: "formal/new/New.cfg",
          wideConfig: "formal/new/New_wide.cfg",
          coveredFiles: [{ path: "packages/untracked/src/file.ts" }],
        },
        {
          id: "blocked.model",
          kind: "tlc",
          status: "blocked",
          spec: "formal/blocked/Blocked.tla",
          config: "formal/blocked/Blocked.cfg",
        },
      ],
    });
    const dir = await makeTempRepo(files);

    const result = await checkFormalManifestCoverage(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    const messages = Arr.map(result.issues, (issue) => issue.message);

    expect(messages).toContain(
      '//#formal:all: active tlc check "new.model" from formal/manifest.json is not wired in turbo.json',
    );
    expect(messages).toContain(
      '//#formal:wide: active tlc check "new.model" from formal/manifest.json is not wired in turbo.json',
    );
    expect(messages).toContain(
      '//#formal:all -> //#formal:replay:model: references "demo.replay", which is not an active tlc/replay check in formal/manifest.json',
    );
    expect(messages).toContain(
      '//#formal:digests: required input "packages/untracked/src/file.ts" is not matched by its turbo.json inputs',
    );
    expect(Arr.some(messages, (message) => Str.includes("blocked.model")(message))).toBe(false);
  });

  test("enforces generated formal task sync when manifest checks declare turboSlug", async () => {
    const files = baseFixture();
    files["formal/manifest.json"] = json({
      schemaVersion: 1,
      checks: [
        {
          id: "demo.model",
          kind: "tlc",
          turboSlug: "model",
          spec: "formal/demo/Demo.tla",
          config: "formal/demo/Demo.cfg",
          wideConfig: "formal/demo/Demo_wide.cfg",
          mutants: [{ name: "m1", config: "formal/demo/Demo_mutant.cfg" }],
          coveredFiles: [{ path: "packages/alpha/src/core.ts" }],
        },
        {
          id: "demo.replay",
          kind: "replay",
          turboSlug: "model",
          replay: ["formal/demo/demo.replay.test.ts"],
          coveredFiles: [{ path: "packages/alpha/src/core.ts" }],
        },
      ],
    });
    const dir = await makeTempRepo(files);

    const result = await checkFormalManifestCoverage(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    const messages = Arr.map(result.issues, (issue) => issue.message);
    expect(messages).toContain(
      'turbo.json tasks: "//#formal:tlc:model" differs from formal/manifest.json',
    );
    expect(messages).toContain('package.json scripts: missing "formal:all"');
  });

  test("checks tools under arbitrary names and requires explicit cache bypasses", async () => {
    const dir = await makeTempRepo({
      "package.json": json({
        name: "fixture",
        scripts: {
          audit: "bun --cwd packages/core mutant-cafe --tsconfig tsconfig.json",
          quality: "bun test src",
          types: "effect-tsgo tsc -p tsconfig.json",
          style: "bunx --bun biome check .",
          pipeline: "biome ci .",
          mutation: "bun x mutant-cafe",
          raw: "bunx turbo run build",
          forced: "bun scripts/turbo-run.ts build --force",
          "check:cached-tail": "bun scripts/turbo-run.ts build && bun run compile",
          "check:allowed": "bun scripts/turbo-run.ts build && bun run clean",
          "check:forward": "bun scripts/turbo-run.ts build -- --force",
          "mutants:core": "bun --cwd packages/core mutant-cafe",
          "audit:uncached": "bun test src",
          compile: "tsc",
          clean: "bun scripts/clean.ts",
        },
      }),
      "turbo.json": json({
        tasks: {
          "//#compile": {},
          "//#clean": { cache: false },
          "//#mutants:core": { cache: false },
        },
      }),
    });
    const report = await checkScriptCachePolicy(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(Arr.map(report.issues, (issue) => issue.message)).toEqual(
      Arr.map(
        [
          "audit",
          "quality",
          "types",
          "style",
          "pipeline",
          "mutation",
          "raw",
          "forced",
          "check:cached-tail",
        ],
        (name) => expect.stringContaining(`script "${name}" bypasses Turbo`),
      ),
    );
  });

  test("resolves the repository runner and cache overrides from a workspace", async () => {
    const dir = await makeTempRepo({
      "package.json": json({ name: "fixture", workspaces: ["packages/*"] }),
      "turbo.json": json({
        tasks: {
          clean: { cache: false },
          compile: { cache: false },
          "@fixture/ui#reset": { cache: false },
        },
      }),
      "packages/ui/package.json": json({
        name: "@fixture/ui",
        scripts: {
          clean: "bun clean.ts",
          compile: "effect-tsgo tsc",
          reset: "bun reset.ts",
          types: "bun --bun effect-tsgo tsc",
          "check:relative": "bun ../../scripts/turbo-run.ts lint && bun run clean && bun run reset",
          "check:local": "bun scripts/turbo-run.ts lint",
          "check:tail": "bun ../../scripts/turbo-run.ts lint && bun run compile",
        },
      }),
      "packages/ui/turbo.json": json({ extends: ["//"], tasks: { compile: { cache: true } } }),
    });
    const report = await checkScriptCachePolicy(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    expect(Arr.map(report.issues, (issue) => issue.message)).toEqual(
      Arr.map(["types", "check:local", "check:tail"], (name) =>
        expect.stringContaining(`script "${name}" bypasses Turbo`),
      ),
    );
  });

  test("enforces generic script-cache-policy without hardcoding script targets", async () => {
    const files = baseFixture();
    files["package.json"] = json({
      name: "fixture",
      private: true,
      workspaces: ["packages/*"],
      scripts: {
        test: "bun scripts/turbo-run.ts test:suite //#test:scripts",
        "test:scripts": "bun test scripts/demo",
        "verify:custom": "bun scripts/custom-check.ts",
        "verify:tail": "bun scripts/turbo-run.ts //#test:scripts && bun test ./other.test.ts",
        "verify:alias": "bun run verify:custom:uncached",
        "check:prefixed": "bun scripts/custom-check.ts && turbo run build",
        "verify:custom:uncached": "bun scripts/custom-check.ts",
        "verify:custom:cached": "turbo run //#test:scripts",
        dev: "bun scripts/dev.ts",
      },
    });
    files["packages/alpha/package.json"] = json({
      name: "@fixture/alpha",
      scripts: {
        build: "vite build && bun run build:ssr",
        "build:ssr": "vite build --ssr",
        "check:real": "bun scripts/check.ts",
        "check:unwired": "bun scripts/check.ts",
        "test:suite": ":",
        "test:a": "bun test test/a.test.ts",
        "test:b": "bun test test/sub",
      },
    });
    files["turbo.json"] = json({
      tasks: {
        "//#test:scripts": { outputs: [] },
        "@fixture/alpha#check:real": { outputs: [] },
      },
    });
    files["packages/alpha/turbo.json"] = json({
      extends: ["//"],
      tasks: {
        build: { outputs: ["dist/**"] },
        "test:suite": { dependsOn: ["test:a", "test:b"], cache: false },
        "test:a": { inputs: ["package.json", "src/**", "test/a.test.ts"], outputs: [] },
        "test:b": { inputs: ["package.json", "src/**", "test/sub/**"], outputs: [] },
      },
    });
    const dir = await makeTempRepo(files);

    const result = await checkScriptCachePolicy(dir).pipe(
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
    const messages = Arr.map(result.issues, (issue) => issue.message);

    expect(messages).toContain(
      'root package.json script "verify:custom" bypasses Turbo; wire it into turbo.json, route it through Turbo, or suffix it with ":uncached"',
    );
    expect(messages).toContain(
      'root package.json script "verify:custom:cached": ":cached" suffix is disallowed; make the default script Turbo-backed and use ":uncached" for explicit opt-out',
    );
    expect(messages).toContain(
      'packages/alpha/package.json script "check:unwired" bypasses Turbo; wire it into turbo.json, route it through Turbo, or suffix it with ":uncached"',
    );
    expect(Arr.some(messages, (m) => Str.includes("verify:tail")(m))).toBe(true);
    expect(Arr.some(messages, (m) => Str.includes("verify:alias")(m))).toBe(true);
    expect(Arr.some(messages, (m) => Str.includes("check:real")(m))).toBe(false);
    expect(Arr.some(messages, (m) => Str.includes("check:prefixed")(m))).toBe(true);
    expect(Arr.some(messages, (m) => Str.includes("verify:custom:uncached")(m))).toBe(false);
    expect(Arr.some(messages, (m) => Str.includes("build:ssr")(m))).toBe(false);
    expect(Arr.some(messages, (m) => Str.includes('"dev"')(m))).toBe(false);
  });
});
