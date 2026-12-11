import { afterEach, describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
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
    expect(
      resolveTurboRunConfig({ args: ["test"], env: { TURBO_CACHE: "local:w" } })
        .singleflightEnabled,
    ).toBe(false);
    expect(
      resolveTurboRunConfig({ args: ["test"], env: { TURBO_SUMMARIZE: "1" } }).singleflightEnabled,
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

describe.skipIf(Bun.which("flock") === null || Bun.which("bash") === null)(
  "turbo-run cross-process singleflight",
  () => {
    // Observe real kernel contention before allowing the leader to finish.
    const setup = async () => {
      const dir = await makeTempDir("kvitbit-sf-");
      const flock = Bun.which("flock");
      if (flock === null) throw new Error("flock required");
      await Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          `${dir}/flock`,
          `#!/bin/bash
"${flock}" "$@"
status=$?
if [[ "$1" == -n && $status == 1 ]]; then touch "${dir}/waiting"; fi
exit "$status"
`,
        );
        yield* fs.chmod(`${dir}/flock`, 0o755);
      }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
      return dir;
    };

    const waitForFile = async (path: string) => {
      let attempts = 750;
      while (!(await Bun.file(path).exists())) {
        attempts -= 1;
        if (attempts === 0) throw new Error(`Timed out waiting for ${path}`);
        await Bun.sleep(20);
      }
    };

    const spawnWorker = async (dir: string, output: string, status: number) => {
      const workerScriptPath = await joinPath(import.meta.dir, "singleflight.ts");
      const code = `
      import * as fs from "node:fs";
      import * as BunServices from "@effect/platform-bun/BunServices";
      import * as Effect from "effect/Effect";
      import { runWithSingleflight } from ${encodeJson(workerScriptPath)};
      const dir = ${encodeJson(dir)};
      const exitCode = await runWithSingleflight({
        singleflightDir: dir,
        sortedHashes: Array.from({length: 12}, (_, i) => "hash-" + i).sort(),
        hasOutputs: false,
        runLeader: () => Effect.promise(async () => {
          fs.appendFileSync(dir + "/runs", "1");
          const deadline = Date.now() + 20000;
          while (!fs.existsSync(dir + "/waiting") && Date.now() < deadline) await Bun.sleep(20);
          if (${status} === 99) await Bun.sleep(20000);
          process.stdout.write(${encodeJson(output)});
          return { exitCode: ${status}, output: ${encodeJson(output)}, interrupted: false };
        }),
        runRestoreFromCache: () => Effect.succeed(0),
        writeOutput: (out) => { process.stdout.write(out); },
      }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
      process.exit(exitCode);
    `;
      const path = await Effect.runPromise(Config.String("PATH"));
      return Bun.spawn(["bun", "-e", code], {
        env: { ...process.env, PATH: `${dir}:${path}` },
        stdout: "pipe",
        stderr: "inherit",
      });
    };

    test.each([0, 7])(
      "replays concurrent output and status %i once",
      async (status) => {
        const dir = await setup();
        const leader = await spawnWorker(dir, "leader", status);
        await waitForFile(`${dir}/runs`);
        const waiter = await spawnWorker(dir, "duplicate", 42);
        expect(await leader.exited).toBe(status);
        expect(await waiter.exited).toBe(status);
        expect(await new Response(leader.stdout).text()).toBe("leader");
        expect(await new Response(waiter.stdout).text()).toBe("leader");
        expect(await readFileText(`${dir}/runs`)).toBe("1");
      },
      30000,
    );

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
      const dir = await setup();
      const leader = await spawnWorker(dir, "leader-output", 99);
      await waitForFile(`${dir}/runs`);
      const waiter = await spawnWorker(dir, "waiter-recovered", 0);
      await waitForFile(`${dir}/waiting`);
      leader.kill("SIGKILL");
      await leader.exited;

      const [waiterOut, waiterCode] = await Promise.all([
        new Response(waiter.stdout).text(),
        waiter.exited,
      ]);

      expect(waiterCode).toBe(0);
      expect(waiterOut).toBe("waiter-recovered");
    }, 30000);
  },
);
