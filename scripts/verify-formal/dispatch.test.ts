import { describe, expect, test } from "bun:test";
import { resolveFormalDispatch } from "./dispatch";

const rootScripts = {
  "formal:selftest": "bun formal/run-formal.ts --selftest",
  "formal:digests": "bun formal/run-formal.ts --check-digests",
  "formal:tlc:lifecycle": "bun formal/run-formal.ts --only lifecycle.model",
  "formal:wide:lifecycle": "bun formal/run-formal.ts --wide --only lifecycle.model",
  "formal:replay:lifecycle": "bun formal/run-formal.ts --only lifecycle.replay",
};

const rootTasks = {
  "//#formal:all": {
    dependsOn: [
      "//#formal:selftest",
      "//#formal:digests",
      "//#formal:tlc:lifecycle",
      "//#formal:replay:lifecycle",
    ],
  },
  "//#formal:wide": {
    dependsOn: [
      "//#formal:selftest",
      "//#formal:digests",
      "//#formal:wide:lifecycle",
      "//#formal:replay:lifecycle",
    ],
  },
};

describe("verify:formal turbo dispatcher", () => {
  test("maps default, --wide, --check-digests, and --selftest to Turbo tasks", () => {
    expect(resolveFormalDispatch({ argv: [], rootScripts, rootTasks })).toEqual({
      kind: "turbo",
      tasks: ["//#formal:all"],
      turboPassThrough: [],
    });
    expect(resolveFormalDispatch({ argv: ["--wide"], rootScripts, rootTasks })).toEqual({
      kind: "turbo",
      tasks: ["//#formal:wide"],
      turboPassThrough: [],
    });
    expect(resolveFormalDispatch({ argv: ["--check-digests"], rootScripts, rootTasks })).toEqual({
      kind: "turbo",
      tasks: ["//#formal:digests"],
      turboPassThrough: [],
    });
    expect(resolveFormalDispatch({ argv: ["--selftest"], rootScripts, rootTasks })).toEqual({
      kind: "turbo",
      tasks: ["//#formal:selftest"],
      turboPassThrough: [],
    });
  });

  test("maps repeatable --only and --wide --only dynamically from turbo.json + package.json", () => {
    expect(
      resolveFormalDispatch({
        argv: ["--only", "lifecycle.model", "--only=lifecycle.replay", "--", "--continue"],
        rootScripts,
        rootTasks,
      }),
    ).toEqual({
      kind: "turbo",
      tasks: ["//#formal:tlc:lifecycle", "//#formal:replay:lifecycle"],
      turboPassThrough: ["--continue"],
    });

    expect(
      resolveFormalDispatch({
        argv: ["--wide", "--only", "lifecycle.model"],
        rootScripts,
        rootTasks,
      }),
    ).toEqual({
      kind: "turbo",
      tasks: ["//#formal:wide:lifecycle"],
      turboPassThrough: [],
    });
  });

  test("routes --update-digests directly to uncached run-formal.ts", () => {
    expect(
      resolveFormalDispatch({
        argv: ["--update-digests", "--only", "lifecycle.model"],
        rootScripts,
        rootTasks,
      }),
    ).toEqual({
      kind: "direct-uncached",
      formalArgs: ["--update-digests", "--only", "lifecycle.model"],
    });
  });

  test("rejects unknown --only check IDs", () => {
    const plan = resolveFormalDispatch({
      argv: ["--only", "does.not.exist"],
      rootScripts,
      rootTasks,
    });
    expect(plan.kind).toBe("error");
  });

  test("forwards Turbo flags even when bun run strips a leading -- separator", () => {
    expect(
      resolveFormalDispatch({
        argv: ["--continue"],
        rootScripts,
        rootTasks,
      }),
    ).toEqual({
      kind: "turbo",
      tasks: ["//#formal:all"],
      turboPassThrough: ["--continue"],
    });
  });

  test("executes bun run verify:formal -- --dry=json end-to-end", async () => {
    const proc = Bun.spawn(
      ["bun", "run", "verify:formal", "--", "--env-mode=loose", "--dry=json"],
      {
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("//#formal:all");
  }, 30000);
});

test("keeps runnable selections alongside manifest skips", () => {
  const plan = resolveFormalDispatch({
    rootScripts,
    rootTasks,
    skippedIds: new Set(["auth-policy.can"]),
    argv: ["--only", "auth-policy.can", "--only", "lifecycle.replay"],
  });
  expect(plan).toEqual({
    kind: "turbo",
    tasks: ["//#formal:replay:lifecycle"],
    skipped: ["auth-policy.can"],
    turboPassThrough: [],
  });
});

test("unknown selectors exit with usage status", async () => {
  const proc = Bun.spawn(["bun", "run", "verify:formal", "--only", "unknown-id"], {
    stderr: "pipe",
  });
  expect(await proc.exited).toBe(2);
});

test.each(["FORMAL_JAVA", "TLA2TOOLS"])(
  "validates explicit %s overrides",
  async (key) => {
    const invalid = "/nonexistent-formal-override";
    const proc = Bun.spawn(["bun", "run", "verify:formal", "--only", "selftest.counter"], {
      env: { ...process.env, [key]: invalid },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, status] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(status).not.toBe(0);
    expect(out + err).toContain(invalid);
  },
  30000,
);

test("skipped checks cannot silently swallow invalid flags", async () => {
  const proc = Bun.spawn(
    ["bun", "run", "verify:formal", "--only", "auth-policy.can", "--not-a-valid-flag"],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(await proc.exited).toBe(2);
});
