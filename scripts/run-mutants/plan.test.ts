import { describe, expect, test } from "bun:test";
import {
  buildLeafArgs,
  buildLeafEnv,
  decodeExcludes,
  parseMutantsInvocation,
  SUMMARY_REL_PATH,
} from "./plan";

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
});
