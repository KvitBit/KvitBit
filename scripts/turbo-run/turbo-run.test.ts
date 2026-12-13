import { afterEach, describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { resolveTurboRunConfig, withCacheDir } from "./config";
import { analyzeDryRun, parseDryRunJson } from "./dry-run";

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
          taskId: "pkg#transit",
          hash: "transit",
          command: "<NONEXISTENT>",
          resolvedTaskDefinition: { cache: true, outputs: [] },
        },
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
      outputs: new Map(),
    });
  });

  test("bypasses singleflight for a graph with only a non-cacheable task", () => {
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

const waitForFile = async (path: string) => {
  for (let attempt = 0; attempt < 1500; attempt += 1) {
    if (await Bun.file(path).exists()) return;
    await Bun.sleep(20);
  }
  throw new Error(`Timed out waiting for ${path}`);
};

const fixture = async (exitCode = 7, queued = false) => {
  const dir = await makeTempDir("kvitbit-sf-");
  const runner = await joinPath(import.meta.dir, "../turbo-run.ts");
  const bin = await joinPath(import.meta.dir, "../../node_modules/.bin");
  const path = await Effect.runPromise(Config.String("PATH"));
  const shared = `${dir}/locks $(touch INJECTED)`;
  const env = {
    PATH: `${bin}:${path}`,
    HOME: dir,
    KVITBIT_TURBO_SINGLEFLIGHT_DIR: shared,
    KVITBIT_TURBO_CACHE_DIR: `${dir}/cache`,
    TURBO_TELEMETRY_DISABLED: "1",
  };
  const task = { inputs: ["probe.sh"], outputs: [] };
  for (const clone of ["one", "two"]) {
    const base = `${dir}/${clone}`;
    await Bun.write(
      `${base}/package.json`,
      encodeJson({
        name: "fixture",
        private: true,
        packageManager: "bun@1.4.2",
        workspaces: ["packages/*"],
        scripts: {
          bad: "bash probe.sh",
          good: "echo good-task",
          depBuild: "bash dep.sh build",
          depOther: "bash dep.sh other",
          build: "bash build.sh",
          other: "bash other.sh",
          nestBuild: `bash barrier.sh build && bun "${runner}" //#build`,
          nestOther: `bash barrier.sh other && bun "${runner}" //#other`,
          nested: `bun "${runner}" //#build && echo nested-done`,
          mutate: "echo ran >> ../mutations",
        },
      }),
    );
    await Bun.write(
      `${base}/turbo.json`,
      encodeJson({
        tasks: {
          "//#bad": task,
          "//#good": task,
          "//#depBuild": { cache: false, inputs: ["dep.sh"] },
          "//#depOther": { cache: false, inputs: ["dep.sh"] },
          "//#other": {
            dependsOn: queued ? ["//#depOther"] : [],
            inputs: ["other.sh"],
            outputs: ["out/**"],
          },
          "//#nestBuild": {
            cache: false,
            passThroughEnv: ["KVITBIT_TURBO_CACHE_DIR", "KVITBIT_TURBO_SINGLEFLIGHT_DIR"],
          },
          "//#nestOther": {
            cache: false,
            passThroughEnv: ["KVITBIT_TURBO_CACHE_DIR", "KVITBIT_TURBO_SINGLEFLIGHT_DIR"],
          },
          "//#build": {
            dependsOn: queued ? ["//#depBuild"] : [],
            inputs: ["build.sh"],
            outputs: ["dist/**"],
          },
          "//#nested": {
            cache: false,
            passThroughEnv: ["KVITBIT_TURBO_CACHE_DIR", "KVITBIT_TURBO_SINGLEFLIGHT_DIR"],
          },
          "//#mutate": { cache: false },
        },
      }),
    );
    await Bun.write(
      `${base}/dep.sh`,
      `if mkdir "../claim-$1" 2>/dev/null; then
  touch "../dep-$1"
  for i in {1..1500}; do [[ -f ../deps ]] && exit 0; sleep .02; done
  exit 1
fi
`,
    );
    await Bun.write(
      `${base}/barrier.sh`,
      `touch "../ready-$1"
for i in {1..1500}; do [[ -f ../go ]] && exit 0; sleep .02; done
exit 1
`,
    );
    await Bun.write(
      `${base}/other.sh`,
      `echo other >> ../others
for i in {1..1500}; do [[ ! -f ../pause || -f ../finish ]] && break; sleep .02; done
rm -rf out && mkdir out && echo other > out/other.txt
`,
    );
    await Bun.write(
      `${base}/build.sh`,
      `echo built >> ../builds
for i in {1..1500}; do [[ ! -f ../pause || -f ../finish ]] && break; sleep .02; done
rm -rf dist && mkdir dist && echo artifact > dist/output.txt
`,
    );
    await Bun.write(
      `${base}/probe.sh`,
      `echo start >> ../runs
for i in {1..1500}; do [[ -f ../finish ]] && break; sleep .02; done
echo end >> ../runs
echo failed-task
exit ${exitCode}
`,
    );
  }
  const spawn = (clone: string, ...args: string[]) =>
    Bun.spawn(["bun", runner, ...args], {
      cwd: `${dir}/${clone}`,
      timeout: 45000,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
  return { dir, shared, spawn };
};

const waitForSupervisors = async (shared: string, count = 2) => {
  const supervisors = new Bun.Glob("run.*/start");
  for (let attempt = 0; attempt < 1500; attempt += 1) {
    if ([...supervisors.scanSync({ cwd: shared })].length === count) return;
    await Bun.sleep(20);
  }
  throw new Error("Timed out waiting for concurrent Turbo supervisors");
};

describe.skipIf(Bun.which("flock") === null || Bun.which("bash") === null)(
  "Turbo processes",
  () => {
    test("restore rolls back earlier outputs if a later parent is blocked", async () => {
      const dir = await makeTempDir("kvitbit-restore-");
      const restore = await joinPath(import.meta.dir, "restore.sh");
      await Bun.write(`${dir}/source/packages/ui/dist/new`, "new");
      await Bun.write(`${dir}/source/packages/ui/reports/file`, "report");
      await Bun.write(`${dir}/source/packages/ui/summary.txt`, "summary");
      await Bun.write(`${dir}/dist/old`, "old");
      await Bun.write(`${dir}/reports`, "keep");
      await Bun.write(`${dir}/patterns`, "dist/**\0reports/file\0");
      const pack = Bun.spawn(["tar", "-cf", "entry.tar", "-C", "source", "packages"], {
        cwd: dir,
      });
      expect(await pack.exited).toBe(0);
      const replay = () =>
        Bun.spawn(["bash", restore, "entry.tar", "packages/ui", "patterns"], {
          cwd: dir,
          stderr: "pipe",
        });
      const failure = replay();
      expect(await failure.exited).not.toBe(0);
      expect(await new Response(failure.stderr).text()).toContain("reports");
      expect(await readFileText(`${dir}/dist/old`)).toBe("old");
      expect(await Bun.file(`${dir}/dist/new`).exists()).toBe(false);
      expect(await readFileText(`${dir}/reports`)).toBe("keep");
      await Bun.write(`${dir}/patterns`, "dist/**\0!dist/old\0");
      expect(await replay().exited).not.toBe(0);
      expect(await readFileText(`${dir}/dist/old`)).toBe("old");
      await Bun.write(`${dir}/patterns`, "dist/**\0summary.txt\0");
      expect(await replay().exited).toBe(0);
      expect(await readFileText(`${dir}/dist/new`)).toBe("new");
      expect(await readFileText(`${dir}/summary.txt`)).toBe("summary");
      expect(await readFileText(`${dir}/reports`)).toBe("keep");
      expect(await Bun.file(`${dir}/dist/old`).exists()).toBe(false);
    });
    test.each([false, true])(
      "shares failures across overlapping tasks, kill wrapper %p",
      async (kill) => {
        const { dir, shared, spawn } = await fixture();
        const first = spawn("one", "//#bad");
        await waitForFile(`${dir}/runs`);
        const second = spawn("two", "//#bad", "//#good", "--continue");
        await waitForSupervisors(shared);
        if (kill) first.kill("SIGKILL");
        await Bun.write(`${dir}/finish`, "");
        const stdout = await new Response(second.stdout).text();
        expect(await second.exited).toBe(7);
        expect(stdout).toContain("good-task");
        expect(stdout).toContain("failed-task");
        expect(await first.exited).toBe(kill ? 137 : 7);
        expect(await readFileText(`${dir}/runs`)).toBe("start\nend\n");
        expect(await Bun.file(`${dir}/one/INJECTED`).exists()).toBe(false);
        expect(await spawn("one", "//#bad").exited).toBe(7);
        expect(await readFileText(`${dir}/runs`)).toBe("start\nend\nstart\nend\n");
      },
      75000,
    );
    test("replays exit 255 when the leader finishes during follower discovery", async () => {
      const { dir, spawn } = await fixture(255);
      const turbo = `${dir}/two/node_modules/.bin/turbo`;
      await Bun.write(
        turbo,
        `#!/bin/bash
if [[ "$*" == *--dry=json* ]]; then
  touch ../discovering
  for i in {1..1500}; do [[ -f ../resume ]] && break; sleep .02; done
fi
exec turbo "$@"
`,
      );
      await Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.chmod(turbo, 0o755);
      }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
      const first = spawn("one", "//#bad");
      await waitForFile(`${dir}/runs`);
      const second = spawn("two", "//#bad");
      await waitForFile(`${dir}/discovering`);
      await Bun.write(`${dir}/finish`, "");
      expect(await first.exited).toBe(255);
      await Bun.write(`${dir}/resume`, "");
      expect(await second.exited).toBe(255);
      expect(await new Response(second.stdout).text()).toContain("failed-task");
      expect(await readFileText(`${dir}/runs`)).toBe("start\nend\n");
    }, 75000);
    test("mixed graphs share cacheable tasks and run each mutation", async () => {
      const { dir, spawn } = await fixture(0);
      const first = spawn("one", "//#bad", "//#mutate");
      await waitForFile(`${dir}/runs`);
      const second = spawn("two", "//#bad", "//#mutate", "--log-order=stream");
      const decoder = new TextDecoder();
      let output = "";
      let released = false;
      for await (const chunk of second.stdout) {
        output += decoder.decode(chunk);
        if (!released && Str.includes(output, "bad: cache miss")) {
          // A cache hit would never exercise the waiting task shim.
          await Bun.write(`${dir}/finish`, "");
          released = true;
        }
      }
      expect(released).toBe(true);
      expect(await first.exited).toBe(0);
      expect(await second.exited).toBe(0);
      expect(await readFileText(`${dir}/runs`)).toBe("start\nend\n");
      expect(await readFileText(`${dir}/mutations`)).toBe("ran\nran\n");
      expect(output).not.toContain("Turbo waiting on task-");
    }, 75000);
    test("nested wrappers can restore an output locked by the parent", async () => {
      const { dir, spawn } = await fixture();
      expect(await spawn("one", "//#build").exited).toBe(0);
      const mixed = spawn("two", "//#build", "//#nested", "--concurrency=1");
      const status = await mixed.exited;
      expect(status).toBe(0);
      expect(await new Response(mixed.stdout).text()).toContain("nested-done");
      expect(await readFileText(`${dir}/two/dist/output.txt`)).toBe("artifact\n");
      expect(await readFileText(`${dir}/builds`)).toBe("built\n");
    }, 60000);

    test("a waiting wrapper can be cancelled before the producer finishes", async () => {
      const { dir, shared, spawn } = await fixture();
      const dry = spawn("one", "//#build", "//#other", "--dry=json");
      const graph = parseDryRunJson(await new Response(dry.stdout).text());
      expect(await dry.exited).toBe(0);
      const [earlier, later] = [...(graph?.tasks ?? [])].sort((a, b) => (a.hash < b.hash ? -1 : 1));
      if (earlier === undefined || later === undefined)
        throw new Error("Missing fixture output hashes");
      await Bun.write(`${dir}/pause`, "");
      const leader = spawn("one", later.taskId);
      await waitForFile(later.taskId === "//#build" ? `${dir}/builds` : `${dir}/others`);
      const waiter = spawn("two", "//#build", "//#other");
      const decoder = new TextDecoder();
      let messages = "";
      for await (const chunk of waiter.stderr) {
        messages += decoder.decode(chunk);
        if (Str.includes(messages, "Turbo waiting on output-")) break;
      }
      expect(messages).toContain("Turbo waiting on output-");
      const probe = () =>
        Bun.spawn(["flock", "-n", `${shared}/${earlier.hash}.outputs.lock`, "true"]).exited;
      expect(await probe()).toBe(1);
      waiter.kill("SIGTERM");
      expect(await waiter.exited).toBe(143);
      expect(await probe()).toBe(0);
      expect(leader.exitCode).toBeNull();
      await Bun.write(`${dir}/finish`, "");
      expect(await leader.exited).toBe(0);
      expect(await spawn("two", "//#build").exited).toBe(0);
      expect(await readFileText(`${dir}/builds`)).toBe("built\n");
    }, 75000);
    test("a nested cold build shares outputs with an independent caller", async () => {
      const { dir, shared, spawn } = await fixture();
      await Bun.write(`${dir}/pause`, "");
      const parent = spawn("one", "//#good", "//#nested");
      await waitForFile(`${dir}/builds`);
      const independent = spawn("two", "//#build");
      await waitForSupervisors(shared, 3);
      await Bun.write(`${dir}/finish`, "");
      expect(await parent.exited).toBe(0);
      expect(await independent.exited).toBe(0);
      expect(await readFileText(`${dir}/builds`)).toBe("built\n");
      expect(await readFileText(`${dir}/two/dist/output.txt`)).toBe("artifact\n");
    }, 75000);

    test.each(["warm", "cold", "queued", "cwd", "workspace"])(
      "reciprocal nested requests restore both artifacts, %s",
      async (mode) => {
        const cold = mode !== "warm";
        const queued = mode !== "warm" && mode !== "cold";
        const { dir, shared, spawn } = await fixture(7, queued);
        if (cold) await Bun.write(`${dir}/pause`, "");
        else await spawn("one", "//#build", "//#other").exited;
        const launch = async (clone: string, ...tasks: string[]) => {
          const caller = mode === "workspace" ? `${clone}/packages/sub` : ".";
          if (mode === "workspace") {
            await Bun.write(`${dir}/${caller}/package.json`, encodeJson({ name: "sub" }));
          }
          for (const file of ["dist/output.txt", "out/other.txt"]) {
            await Bun.write(`${dir}/${caller}/${file}`, "caller data");
          }
          if (mode !== "cwd" && mode !== "workspace") return spawn(clone, ...tasks);
          return mode === "cwd"
            ? spawn(caller, `--cwd=${dir}/${clone}`, ...tasks)
            : spawn(caller, ...tasks);
        };
        if (queued) {
          // Either queued outer task can miss before the nested build publishes.
          await Bun.write(`${dir}/one/dist/obsolete`, "obsolete");
          await Bun.write(`${dir}/two/out/obsolete`, "obsolete");
        }
        const left = await launch("one", "//#build", "//#nestOther");
        const right = await launch("two", "//#other", "//#nestBuild");
        await Promise.all([waitForFile(`${dir}/ready-build`), waitForFile(`${dir}/ready-other`)]);
        const builds = [waitForFile(`${dir}/builds`), waitForFile(`${dir}/others`)];
        if (queued) {
          await Promise.all([waitForFile(`${dir}/dep-build`), waitForFile(`${dir}/dep-other`)]);
          await Bun.write(`${dir}/go`, "");
          await Promise.race(builds);
          await Bun.write(`${dir}/deps`, "");
        } else {
          await Promise.all(builds);
          await Bun.write(`${dir}/go`, "");
        }
        await Promise.all(builds);
        if (cold) {
          const waits = new Bun.Glob("run.*/wait.*");
          for (let i = 0; i < 1000; i += 1) {
            if ([...waits.scanSync({ cwd: shared })].length >= 2) break;
            await Bun.sleep(20);
          }
          if ([...waits.scanSync({ cwd: shared })].length < 2)
            throw new Error("Nested requests did not contend");
          await Bun.write(`${dir}/finish`, "");
        }
        expect(await Promise.all([left.exited, right.exited])).toEqual([0, 0]);
        for (const clone of ["one", "two"]) {
          const caller = mode === "workspace" ? `${clone}/packages/sub` : ".";
          for (const file of ["dist/output.txt", "out/other.txt"]) {
            expect(await readFileText(`${dir}/${caller}/${file}`)).toBe("caller data");
          }
          expect(await Bun.file(`${dir}/${clone}/dist/obsolete`).exists()).toBe(false);
          expect(await Bun.file(`${dir}/${clone}/out/obsolete`).exists()).toBe(false);
          expect(await readFileText(`${dir}/${clone}/dist/output.txt`)).toBe("artifact\n");
          expect(await readFileText(`${dir}/${clone}/out/other.txt`)).toBe("other\n");
        }
        expect(await readFileText(`${dir}/builds`)).toBe("built\n");
        expect(await readFileText(`${dir}/others`)).toBe("other\n");
        for (const archive of new Bun.Glob("*.tar.zst").scanSync({
          cwd: `${dir}/cache`,
          absolute: true,
        })) {
          const listing = Bun.spawn(["tar", "-tf", archive]);
          expect(await new Response(listing.stdout).text()).not.toContain("obsolete");
          expect(await listing.exited).toBe(0);
        }
      },
      75000,
    );
    test("mutations run for both callers", async () => {
      const { dir, spawn } = await fixture();
      const first = spawn("one", "//#mutate");
      const second = spawn("two", "//#mutate");
      expect(await first.exited).toBe(0);
      expect(await second.exited).toBe(0);
      expect(await readFileText(`${dir}/mutations`)).toBe("ran\nran\n");
    }, 30000);
  },
);
