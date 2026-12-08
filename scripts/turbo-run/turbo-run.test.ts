import { afterEach, describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { resolveTurboRunConfig, withCacheDir } from "./config";
import { analyzeDryRun, parseDryRunJson } from "./dry-run";
import { runWithSingleflight } from "./singleflight";

const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);

const tempDirs: Array<string> = [];

const makeTempDir = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectory({ prefix });
    tempDirs.push(dir);
    return dir;
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

const readFileText = (filePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFileString(filePath);
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

const joinPath = (...parts: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.join(...parts);
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

afterEach(() =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const dir of tempDirs.splice(0)) {
      yield* fs.remove(dir, { recursive: true, force: true });
    }
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise),
);

describe("turbo-run config", () => {
  test("uses shared machine-local cache dir on dev machines and omits it in CI", () => {
    const dev = resolveTurboRunConfig({ args: ["lint"], env: { XDG_CACHE_HOME: "/tmp/xdg" } });
    expect(dev.cacheDir).toBe("/tmp/xdg/kvitbit/turbo-cache");
    expect(dev.singleflightDir).toBe("/tmp/xdg/kvitbit/turbo-singleflight");
    expect(dev.singleflightEnabled).toBe(true);

    const ci = resolveTurboRunConfig({
      args: ["lint"],
      env: { CI: "true", XDG_CACHE_HOME: "/tmp/xdg" },
    });
    expect(ci.cacheDir).toBeUndefined();
    expect(ci.singleflightEnabled).toBe(true);
  });

  test("respects explicit --cache-dir and env overrides", () => {
    const withFlag = resolveTurboRunConfig({
      args: ["lint", "--cache-dir=/custom"],
      env: { XDG_CACHE_HOME: "/tmp/xdg" },
    });
    expect(withFlag.cacheDir).toBeUndefined();

    const withEnv = resolveTurboRunConfig({
      args: ["lint"],
      env: {
        TURBO_CACHE_DIR: "/env/turbo-cache",
        KVITBIT_TURBO_SINGLEFLIGHT_DIR: "/env/sf",
      },
    });
    expect(withEnv.cacheDir).toBe("/env/turbo-cache");
    expect(withEnv.singleflightDir).toBe("/env/sf");
  });

  test("disables singleflight on bypass flags or env opt-out", () => {
    expect(resolveTurboRunConfig({ args: ["lint", "--force"], env: {} }).singleflightEnabled).toBe(
      false,
    );
    expect(
      resolveTurboRunConfig({ args: ["lint", "--force=true"], env: {} }).singleflightEnabled,
    ).toBe(false);
    expect(
      resolveTurboRunConfig({ args: ["lint", "--no-cache"], env: {} }).singleflightEnabled,
    ).toBe(false);
    expect(
      resolveTurboRunConfig({ args: ["lint", "--cache=local:w"], env: {} }).singleflightEnabled,
    ).toBe(false);
    expect(
      resolveTurboRunConfig({ args: ["lint", "--summarize"], env: {} }).singleflightEnabled,
    ).toBe(false);
    expect(
      resolveTurboRunConfig({ args: ["lint", "--dry=json"], env: {} }).singleflightEnabled,
    ).toBe(false);
    expect(resolveTurboRunConfig({ args: ["--help"], env: {} }).singleflightEnabled).toBe(false);
    expect(
      resolveTurboRunConfig({ args: ["lint"], env: { KVITBIT_TURBO_SINGLEFLIGHT: "0" } })
        .singleflightEnabled,
    ).toBe(false);
    expect(
      resolveTurboRunConfig({ args: ["lint"], env: { TURBO_FORCE: "true" } }).singleflightEnabled,
    ).toBe(false);
  });

  test("inserts --cache-dir before pass-through -- separator", () => {
    expect(
      withCacheDir({ args: ["//#formal:all", "--", "--continue"], cacheDir: "/tmp/cache" }),
    ).toEqual(["//#formal:all", "--cache-dir=/tmp/cache", "--", "--continue"]);
  });
});

describe("turbo-run dry-run analysis", () => {
  test("extracts sorted unique hashes and allows no-op aggregate tasks", () => {
    const plan = analyzeDryRun({
      tasks: [
        {
          taskId: "//#formal:all",
          hash: "agg",
          command: ":",
          resolvedTaskDefinition: { cache: false, outputs: [] },
        },
        {
          taskId: "//#formal:digests",
          hash: "bbb",
          command: "bun formal/run-formal.ts --check-digests",
          resolvedTaskDefinition: { cache: true, outputs: [] },
        },
        {
          taskId: "//#formal:selftest",
          hash: "aaa",
          command: "bun formal/run-formal.ts --selftest",
          resolvedTaskDefinition: { cache: true, outputs: [] },
        },
      ],
    });
    expect(plan).toEqual({
      eligible: true,
      hashes: ["aaa", "bbb"],
      hasOutputs: false,
    });
  });

  test("bypasses singleflight when a real non-cacheable task is present", () => {
    const plan = analyzeDryRun({
      tasks: [
        {
          taskId: "@kvitbit/db#db:generate",
          hash: "hhh",
          command: "drizzle-kit generate",
          resolvedTaskDefinition: { cache: false, outputs: ["drizzle/**"] },
        },
      ],
    });
    expect(plan.eligible).toBe(false);
  });

  test("parses dry-run JSON even with leading non-JSON text", () => {
    const parsed = parseDryRunJson('WARNING something\n{"tasks":[]}');
    expect(parsed).toEqual({ tasks: [] });
  });
});

describe("turbo-run cross-process singleflight", () => {
  const spawnWorker = async (params: {
    readonly singleflightDir: string;
    readonly counterFile: string;
    readonly hashes: ReadonlyArray<string>;
    readonly delayMs: number;
    readonly exitCode: number;
    readonly output: string;
  }) => {
    const workerScriptPath = await joinPath(import.meta.dir, "singleflight.ts");
    const code = `
      import * as fs from "node:fs";
      import * as BunServices from "@effect/platform-bun/BunServices";
      import * as Effect from "effect/Effect";
      import { runWithSingleflight } from ${encodeJson(workerScriptPath)};

      const exitCode = await runWithSingleflight({
        singleflightDir: ${encodeJson(params.singleflightDir)},
        sortedHashes: ${encodeJson(params.hashes)},
        hasOutputs: false,
        runLeader: () => Effect.promise(async () => {
          fs.appendFileSync(${encodeJson(params.counterFile)}, "1\\n");
          await Bun.sleep(${params.delayMs});
          process.stdout.write(${encodeJson(params.output)});
          return { exitCode: ${params.exitCode}, output: ${encodeJson(params.output)}, interrupted: false };
        }),
        runRestoreFromCache: () => Effect.succeed(0),
        writeOutput: (out) => { process.stdout.write(out); },
      }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
      process.exit(exitCode);
    `;
    return Bun.spawn(["bun", "-e", code], { stdout: "pipe", stderr: "pipe" });
  };

  test("coalesces two concurrent processes into a single execution and replays output + exit code", async () => {
    const dir = await makeTempDir("kvitbit-sf-concurrent-");
    const counterFile = await joinPath(dir, "runs.txt");

    const p1 = await spawnWorker({
      singleflightDir: dir,
      counterFile,
      hashes: [
        "hash-01",
        "hash-02",
        "hash-03",
        "hash-04",
        "hash-05",
        "hash-06",
        "hash-07",
        "hash-08",
        "hash-09",
        "hash-10",
      ],
      delayMs: 250,
      exitCode: 0,
      output: "hello-singleflight\n",
    });
    await Bun.sleep(40);
    const p2 = await spawnWorker({
      singleflightDir: dir,
      counterFile,
      hashes: [
        "hash-01",
        "hash-02",
        "hash-03",
        "hash-04",
        "hash-05",
        "hash-06",
        "hash-07",
        "hash-08",
        "hash-09",
        "hash-10",
      ],
      delayMs: 250,
      exitCode: 0,
      output: "hello-singleflight\n",
    });

    const [out1, out2, code1, code2] = await Promise.all([
      new Response(p1.stdout).text(),
      new Response(p2.stdout).text(),
      p1.exited,
      p2.exited,
    ]);

    expect(code1).toBe(0);
    expect(code2).toBe(0);
    expect(out1).toBe("hello-singleflight\n");
    expect(out2).toBe("hello-singleflight\n");
    const runs = Str.split("\n")(Str.trim(await readFileText(counterFile)));
    expect(runs).toHaveLength(1);
  });

  test("never replays stale failures on tight back-to-back sequential runs", async () => {
    const dir = await makeTempDir("kvitbit-sf-stale-");
    let runs = 0;

    const runOnce = (exitCode: number, output: string) =>
      runWithSingleflight({
        singleflightDir: dir,
        sortedHashes: ["hash-fail"],
        hasOutputs: false,
        runLeader: () =>
          Effect.sync(() => {
            runs += 1;
            return { exitCode, output, interrupted: false };
          }),
        runRestoreFromCache: () => Effect.succeed(0),
        writeOutput: () => undefined,
      }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

    for (let i = 0; i < 5; i += 1) {
      expect(await runOnce(2, "failed\n")).toBe(2);
      expect(await runOnce(0, "recovered\n")).toBe(0);
    }
    expect(runs).toBe(10);
  });

  test("does not evaluate shell metacharacters in singleflightDir", async () => {
    const base = await makeTempDir("kvitbit-sf-meta-");
    const marker = await joinPath(base, "INJECTED");
    const trickyDir = await joinPath(base, `dir$(touch ${marker})`);

    const code = await runWithSingleflight({
      singleflightDir: trickyDir,
      sortedHashes: ["hash-meta"],
      hasOutputs: false,
      runLeader: () => Effect.succeed({ exitCode: 0, output: "ok\n", interrupted: false }),
      runRestoreFromCache: () => Effect.succeed(0),
      writeOutput: () => undefined,
    }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

    expect(code).toBe(0);
    const markerExists = await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return yield* fs.exists(marker);
    }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
    expect(markerExists).toBe(false);
  });

  test("recovers cleanly when leader is SIGKILLed while waiter is blocked", async () => {
    const dir = await makeTempDir("kvitbit-sf-crash-");
    const counterFile = await joinPath(dir, "runs.txt");

    const leader = await spawnWorker({
      singleflightDir: dir,
      counterFile,
      hashes: ["hash-crash"],
      delayMs: 5000,
      exitCode: 0,
      output: "leader-output\n",
    });
    await Bun.sleep(80);

    const waiter = await spawnWorker({
      singleflightDir: dir,
      counterFile,
      hashes: ["hash-crash"],
      delayMs: 50,
      exitCode: 0,
      output: "waiter-recovered\n",
    });
    await Bun.sleep(80);

    leader.kill("SIGKILL");
    await leader.exited;

    const [waiterOut, waiterCode] = await Promise.all([
      new Response(waiter.stdout).text(),
      waiter.exited,
    ]);

    expect(waiterCode).toBe(0);
    expect(waiterOut).toBe("waiter-recovered\n");
  });
});
