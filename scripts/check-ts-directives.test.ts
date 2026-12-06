import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

test("the CLI reports directives in comments and ignores strings, template text, and Markdown", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-ts-directives-" });
    const script = path.join(import.meta.dirname, "check-ts-directives.mjs");
    yield* fs.writeFileString(
      path.join(root, "bad.etsx"),
      Arr.join(
        [
          "// @ts-nocheck",
          "/// @ts-ignore",
          "const view = <div />;",
          "/**",
          " * @ts-expect-error",
          " */",
          "/* @ts-ignore */",
          "// @ts-ignoreWithoutSeparator",
          "// @ts-NoCheck",
        ],
        "\r\n",
      ),
    );
    yield* fs.writeFileString(
      path.join(root, "clean.mts"),
      Arr.join(
        [
          'const example = "// @ts-ignore";',
          'const block = "/* @ts-nocheck */";',
          "const template = `",
          "// @ts-expect-error",
          "`;",
          "// A regular comment.",
        ],
        "\n",
      ),
    );
    yield* fs.writeFileString(path.join(root, "example.md"), "// @ts-ignore\n");

    yield* fs.writeFileString(path.join(root, "package.json"), '{"type":"commonjs"}');
    const topLevelReturn = 'if (process.platform !== "linux") return;\n';
    const commonJsDirective = topLevelReturn + "// @ts-ignore\n";
    yield* fs.writeFileString(path.join(root, "clean.cjs"), topLevelReturn);
    yield* fs.writeFileString(path.join(root, "clean.js"), topLevelReturn);
    yield* fs.writeFileString(path.join(root, "common.cjs"), commonJsDirective);
    yield* fs.writeFileString(path.join(root, "common.js"), commonJsDirective);
    yield* fs.writeFileString(path.join(root, "later.ts"), "// @ts-expect-error\n");

    const run = Effect.fn(function* (args: string[]) {
      const child = yield* spawner.spawn(
        ChildProcess.make("bun", [script, ...args], { cwd: root }),
      );
      return yield* Effect.all(
        { status: child.exitCode, stderr: child.stderr.pipe(Stream.decodeText, Stream.mkString) },
        { concurrency: "unbounded" },
      );
    });

    for (const args of [[], ["."], ["bad.etsx", "common.cjs", "common.js", "later.ts"]]) {
      const { status, stderr } = yield* run(args);
      expect(Number(status)).toBe(1);
      expect(Str.split(Str.trimEnd(stderr), "\n")).toEqual([
        expect.stringContaining("bad.etsx:1: @ts-nocheck"),
        expect.stringContaining("bad.etsx:2: @ts-ignore"),
        expect.stringContaining("bad.etsx:5: @ts-expect-error"),
        expect.stringContaining("bad.etsx:7: @ts-ignore"),
        expect.stringContaining("bad.etsx:8: @ts-ignore"),
        expect.stringContaining("bad.etsx:9: @ts-NoCheck"),
        expect.stringContaining("common.cjs:2: @ts-ignore"),
        expect.stringContaining("common.js:2: @ts-ignore"),
        expect.stringContaining("later.ts:1: @ts-expect-error"),
      ]);
      expect(stderr).toContain("expectTypeOf from bun:test");
    }

    const { status, stderr } = yield* run(["clean.cjs", "clean.js", "clean.mts", "example.md"]);
    expect(Number(status)).toBe(0);
    expect(stderr).toBe("");
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));
