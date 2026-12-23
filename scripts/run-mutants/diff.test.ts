import { describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import { computePackageDiffSha, extractPackageDiff, hashPackageDiff } from "./diff";
import { appendStepSummary } from "./summary";

class GitFixtureError extends Schema.TaggedError<
  GitFixtureError,
  { readonly brand: unique symbol }
>()("GitFixtureError", { message: Schema.String }) {}

const runGit = Effect.fn("RunMutantsTest.runGit")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make("git", args, { cwd }));
      return yield* handle.exitCode;
    }),
  );
  if (Number(code) !== 0) {
    return yield* GitFixtureError.make({
      message: `git ${Arr.join(args, " ")} exited ${code}`,
    });
  }
});

const withTempDir = <A, E>(use: (dir: string) => Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "run-mutants-test-" });
      return yield* use(dir);
    }),
  ).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

const demoSource = (marker: string) =>
  Arr.join(
    [
      "export const computeA = (x: number): number => x + 1;",
      "export const computeB = (x: number): number => x + 2;",
      "export const computeC = (x: number): number => x + 3;",
      "export const computeD = (x: number): number => x + 4;",
      "export const computeE = (x: number): number => x + 5;",
      `export const marker = "${marker}";`,
      "",
    ],
    "\n",
  );

describe("run-mutants diff hashing", () => {
  test("distinguishes cross-package rename from plain copy in a real git repo", async () => {
    const result = await withTempDir((dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        yield* runGit(dir, ["init", "-q", "-b", "main"]);
        yield* runGit(dir, ["config", "user.email", "test@kvitbit.test"]);
        yield* runGit(dir, ["config", "user.name", "Test"]);

        yield* fs.makeDirectory(path.join(dir, "scripts"), { recursive: true });
        yield* fs.makeDirectory(path.join(dir, "packages/domain/src"), { recursive: true });
        yield* fs.writeFileString(path.join(dir, "scripts/zz-source.ts"), demoSource("before"));
        yield* runGit(dir, ["add", "."]);
        yield* runGit(dir, ["commit", "-q", "-m", "base"]);

        // Branch A: rename scripts/zz-source.ts into packages/domain/src/zzDemo.ts with 1 edit.
        yield* runGit(dir, ["checkout", "-q", "-b", "rename-branch"]);
        yield* fs.remove(path.join(dir, "scripts/zz-source.ts"));
        yield* fs.writeFileString(
          path.join(dir, "packages/domain/src/zzDemo.ts"),
          demoSource("after"),
        );
        yield* runGit(dir, ["add", "-A"]);
        yield* runGit(dir, ["commit", "-q", "-m", "rename into domain"]);

        const renameSha = yield* computePackageDiffSha({
          repoRoot: dir,
          packageDir: "packages/domain",
          range: "main...HEAD",
        });

        // Adding an unrelated change outside packages/domain keeps the exact same SHA.
        yield* fs.writeFileString(path.join(dir, "scripts/unrelated.ts"), "export const u = 1;\n");
        yield* runGit(dir, ["add", "-A"]);
        yield* runGit(dir, ["commit", "-q", "-m", "unrelated script edit"]);

        const renameWithUnrelatedSha = yield* computePackageDiffSha({
          repoRoot: dir,
          packageDir: "packages/domain",
          range: "main...HEAD",
        });

        // Branch B: copy identical final file into packages/domain while keeping scripts/zz-source.ts.
        yield* runGit(dir, ["checkout", "-q", "-b", "copy-branch", "main"]);
        yield* fs.makeDirectory(path.join(dir, "packages/domain/src"), { recursive: true });
        yield* fs.writeFileString(
          path.join(dir, "packages/domain/src/zzDemo.ts"),
          demoSource("after"),
        );
        yield* runGit(dir, ["add", "-A"]);
        yield* runGit(dir, ["commit", "-q", "-m", "copy into domain"]);

        const copySha = yield* computePackageDiffSha({
          repoRoot: dir,
          packageDir: "packages/domain",
          range: "main...HEAD",
        });

        return { renameSha, renameWithUnrelatedSha, copySha };
      }),
    );

    expect(Option.isSome(result.renameSha)).toBe(true);
    expect(Option.isSome(result.renameWithUnrelatedSha)).toBe(true);
    expect(Option.isSome(result.copySha)).toBe(true);
    expect(Option.getOrUndefined(result.renameWithUnrelatedSha)).toBe(
      Option.getOrUndefined(result.renameSha),
    );
    expect(Option.getOrUndefined(result.renameSha)).not.toBe(Option.getOrUndefined(result.copySha));
  });

  test("returns Option.none for non-empty metadata-only diffs without unified file headers", async () => {
    const sha = await withTempDir((dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        yield* runGit(dir, ["init", "-q", "-b", "main"]);
        yield* runGit(dir, ["config", "user.email", "test@kvitbit.test"]);
        yield* runGit(dir, ["config", "user.name", "Test"]);

        yield* fs.makeDirectory(path.join(dir, "scripts"), { recursive: true });
        yield* fs.makeDirectory(path.join(dir, "packages/domain/src"), { recursive: true });
        yield* fs.writeFileString(path.join(dir, "scripts/pure.ts"), demoSource("same"));
        yield* runGit(dir, ["add", "."]);
        yield* runGit(dir, ["commit", "-q", "-m", "base"]);

        yield* runGit(dir, ["checkout", "-q", "-b", "pure-rename"]);
        yield* fs.makeDirectory(path.join(dir, "packages/domain/src"), { recursive: true });
        yield* runGit(dir, ["mv", "scripts/pure.ts", "packages/domain/src/pure.ts"]);
        yield* runGit(dir, ["commit", "-q", "-m", "pure 100% rename"]);

        return yield* computePackageDiffSha({
          repoRoot: dir,
          packageDir: "packages/domain",
          range: "main...HEAD",
        });
      }),
    );

    expect(Option.isNone(sha)).toBe(true);
  });

  test("extractPackageDiff keeps only sections targeting packageDir and handles quoted paths", () => {
    const fullDiff = Arr.join(
      [
        "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts",
        "--- a/apps/web/src/a.ts",
        "+++ b/apps/web/src/a.ts",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        'diff --git "a/packages/domain/src/with space.ts" "b/packages/domain/src/with space.ts"',
        '--- "a/packages/domain/src/with space.ts"',
        '+++ "b/packages/domain/src/with space.ts"',
        "@@ -1 +1 @@",
        "-a",
        "+b",
      ],
      "\n",
    );

    const extracted = extractPackageDiff({ fullDiff, packageDir: "packages/domain" });
    expect(extracted).toContain('+++ "b/packages/domain/src/with space.ts"');
    expect(extracted).not.toContain("apps/web/src/a.ts");
    expect(hashPackageDiff({ fullDiff: "", packageDir: "packages/domain" })).not.toBe(
      hashPackageDiff({ fullDiff, packageDir: "packages/domain" }),
    );
  });
});

describe("run-mutants step summary replay", () => {
  test("appends summary content across repeated runs and skips missing or empty files", async () => {
    const result = await withTempDir((dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const summaryPath = path.join(dir, "summary.md");
        const stepSummaryPath = path.join(dir, "step-summary.md");

        // Missing file does nothing.
        yield* appendStepSummary({ summaryPath, stepSummaryPath });
        const afterMissing = yield* fs.exists(stepSummaryPath);

        // Empty file (text-mode placeholder) does nothing.
        yield* fs.writeFileString(summaryPath, "");
        yield* appendStepSummary({ summaryPath, stepSummaryPath });
        const afterEmpty = yield* fs.exists(stepSummaryPath);

        // First replay (miss) and second replay (hit) both append cleanly with trailing newline.
        yield* fs.writeFileString(summaryPath, "<!-- mutant.cafe -->\n0 selected");
        yield* appendStepSummary({ summaryPath, stepSummaryPath });
        yield* appendStepSummary({ summaryPath, stepSummaryPath });

        const finalText = yield* fs.readFileString(stepSummaryPath);
        return { afterMissing, afterEmpty, finalText };
      }),
    );

    expect(result.afterMissing).toBe(false);
    expect(result.afterEmpty).toBe(false);
    expect(result.finalText).toBe(
      "<!-- mutant.cafe -->\n0 selected\n<!-- mutant.cafe -->\n0 selected\n",
    );
  });
});
