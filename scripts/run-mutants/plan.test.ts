import { describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  buildLeafArgs,
  buildLeafEnv,
  decodeExcludes,
  HASHED_LEAF_ENV_KEYS,
  PASSTHROUGH_LEAF_ENV_KEYS,
  parseMutantsInvocation,
  SUMMARY_REL_PATH,
} from "./plan";

const TurboMutantsTaskConfig = Schema.Struct({
  tasks: Schema.Struct({
    mutants: Schema.Struct({
      env: Schema.Array(Schema.String),
      passThroughEnv: Schema.Array(Schema.String),
      outputs: Schema.Array(Schema.String),
    }),
  }),
});

const decodeTurboConfig = Schema.decodeEffect(Schema.fromJsonString(TurboMutantsTaskConfig));

describe("run-mutants plan", () => {
  test("parses cacheable CI invocation and canonicalizes exclude order", () => {
    const plan = parseMutantsInvocation([
      "core",
      "--",
      "--in-diff-range",
      "origin/main...HEAD",
      "--exclude",
      "**/testing/**",
      "--exclude=**/fakes.ts",
      "--exclude",
      "**/testing/**",
      "--max-mutants",
      "120",
      "--advisory",
      "--format",
      "github",
      "--jobs",
      "4",
    ]);

    expect(plan).toEqual({
      _tag: "TurboCached",
      target: { key: "core", workspace: "@kvitbit/core", packageDir: "packages/core" },
      range: "origin/main...HEAD",
      excludes: ["**/fakes.ts", "**/testing/**"],
      maxMutants: 120,
      advisory: true,
      format: "github",
      jobs: 4,
      exportedOnly: false,
      rawArgs: [
        "--in-diff-range",
        "origin/main...HEAD",
        "--exclude",
        "**/testing/**",
        "--exclude=**/fakes.ts",
        "--exclude",
        "**/testing/**",
        "--max-mutants",
        "120",
        "--advisory",
        "--format",
        "github",
        "--jobs",
        "4",
      ],
    });
  });

  test("round-trips leaf env into exact mutant-cafe arguments with summary output", () => {
    const plan = parseMutantsInvocation([
      "domain",
      "--in-diff-range=origin/main...HEAD",
      "--max-mutants=400",
      "--advisory",
      "--format=github",
      "--exported-only",
      "--jobs=4",
    ]);
    expect(plan._tag).toBe("TurboCached");
    if (plan._tag !== "TurboCached") return;

    const env = buildLeafEnv({ plan, diffSha: "abc123" });
    expect(env).toEqual({
      KVITBIT_MUTANTS_DIFF_SHA: "abc123",
      KVITBIT_MUTANTS_RANGE: "origin/main...HEAD",
      KVITBIT_MUTANTS_MAX: "400",
      KVITBIT_MUTANTS_ADVISORY: "1",
      KVITBIT_MUTANTS_FORMAT: "github",
      KVITBIT_MUTANTS_EXCLUDES: "",
      KVITBIT_MUTANTS_EXPORTED_ONLY: "1",
      KVITBIT_MUTANTS_JOBS: "4",
    });

    expect(buildLeafArgs(env)).toEqual([
      "--tsconfig",
      "tsconfig.mutants.json",
      "--summary-md",
      SUMMARY_REL_PATH,
      "--in-diff-range",
      "origin/main...HEAD",
      "--max-mutants",
      "400",
      "--advisory",
      "--format",
      "github",
      "--exported-only",
      "--jobs",
      "4",
    ]);
  });

  test("omits --summary-md in text mode so mutant-cafe keeps text advisory output", () => {
    const plan = parseMutantsInvocation(["domain", "--advisory"]);
    expect(plan._tag).toBe("TurboCached");
    if (plan._tag !== "TurboCached") return;

    const env = buildLeafEnv({ plan, diffSha: "full" });
    expect(buildLeafArgs(env)).toEqual(["--tsconfig", "tsconfig.mutants.json", "--advisory"]);
  });

  test("falls back to DirectUncached for ad-hoc or unhashed flags", () => {
    for (const args of [
      ["core", "--list"],
      ["core", "--file", "src/policy/can.ts"],
      ["domain", "--in-diff", "patch.diff"],
      ["domain", "--summary-md", "custom.md"],
      ["core", "--timeout", "30"],
      ["core", "--cold"],
      ["core", "--help"],
      ["core", "--in-diff-range", "invalid-range"],
      ["core", "--max-mutants", "-1"],
      ["core", "--jobs", "0"],
    ]) {
      expect(parseMutantsInvocation(args)._tag).toBe("DirectUncached");
    }
  });

  test("rejects missing or unknown targets", () => {
    expect(parseMutantsInvocation([])._tag).toBe("Error");
    expect(parseMutantsInvocation(["web"])._tag).toBe("Error");
  });

  test("decodeExcludes splits newline-delimited globs and ignores empty entries", () => {
    expect(decodeExcludes(undefined)).toEqual([]);
    expect(decodeExcludes("")).toEqual([]);
    expect(decodeExcludes("**/fakes.ts\n**/testing/**")).toEqual(["**/fakes.ts", "**/testing/**"]);
  });

  test("packages/{domain,core}/turbo.json env and passThroughEnv match plan leaf keys", async () => {
    await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoRoot = path.resolve(import.meta.dir, "../..");

      for (const relPath of ["packages/domain/turbo.json", "packages/core/turbo.json"]) {
        const raw = yield* fs.readFileString(path.join(repoRoot, relPath));
        const parsed = yield* decodeTurboConfig(raw);
        const task = parsed.tasks.mutants;

        expect(Arr.filter(task.env, (k) => k !== "TZ")).toEqual([...HASHED_LEAF_ENV_KEYS]);
        expect(Arr.filter(task.passThroughEnv, (k) => k !== "CI")).toEqual([
          ...PASSTHROUGH_LEAF_ENV_KEYS,
        ]);
        expect(task.outputs).toEqual([SUMMARY_REL_PATH]);
      }
    }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
  });
});
