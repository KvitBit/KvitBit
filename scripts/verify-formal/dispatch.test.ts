import { describe, expect, test } from "bun:test";
import { type FormalDispatchCheck, resolveFormalDispatch } from "./dispatch";

const checks: ReadonlyArray<FormalDispatchCheck> = [
  {
    id: "lifecycle.model",
    kind: "tlc",
    turboSlug: "lifecycle",
    wideConfig: "formal/lifecycle/DocumentLifecycle_wide.cfg",
  },
  {
    id: "lifecycle.replay",
    kind: "replay",
    turboSlug: "lifecycle",
  },
  {
    id: "outbox.alerts",
    kind: "tlc",
    turboSlug: "outbox-alerts",
  },
  {
    id: "auth-policy.can",
    kind: "exhaustive",
  },
  {
    id: "blocked.model",
    kind: "tlc",
    status: "blocked",
    turboSlug: "blocked",
  },
  {
    id: "unslugged.model",
    kind: "tlc",
  },
];

describe("verify:formal turbo dispatcher", () => {
  test("maps default, --wide, --check-digests, and --selftest to Turbo tasks", () => {
    expect(resolveFormalDispatch({ argv: [], checks })).toEqual({
      kind: "turbo",
      tasks: ["//#formal:all"],
      turboPassThrough: [],
    });
    expect(resolveFormalDispatch({ argv: ["--wide"], checks })).toEqual({
      kind: "turbo",
      tasks: ["//#formal:wide"],
      turboPassThrough: [],
    });
    expect(resolveFormalDispatch({ argv: ["--check-digests"], checks })).toEqual({
      kind: "turbo",
      tasks: ["//#formal:digests"],
      turboPassThrough: [],
    });
    expect(resolveFormalDispatch({ argv: ["--selftest"], checks })).toEqual({
      kind: "turbo",
      tasks: ["//#formal:selftest"],
      turboPassThrough: [],
    });
  });

  test("maps repeatable --only and --wide --only directly from formal/manifest.json", () => {
    expect(
      resolveFormalDispatch({
        argv: ["--only", "lifecycle.model", "--only=lifecycle.replay", "--", "--continue"],
        checks,
      }),
    ).toEqual({
      kind: "turbo",
      tasks: ["//#formal:tlc:lifecycle", "//#formal:replay:lifecycle"],
      turboPassThrough: ["--continue"],
    });

    expect(
      resolveFormalDispatch({
        argv: ["--wide", "--only", "lifecycle.model", "--only", "outbox.alerts"],
        checks,
      }),
    ).toEqual({
      kind: "turbo",
      tasks: ["//#formal:wide:lifecycle", "//#formal:tlc:outbox-alerts"],
      turboPassThrough: [],
    });
  });

  test("routes --update-digests directly to uncached run-formal.ts", () => {
    expect(
      resolveFormalDispatch({
        argv: ["--update-digests", "--only", "lifecycle.model"],
        checks,
      }),
    ).toEqual({
      kind: "direct-uncached",
      formalArgs: ["--update-digests", "--only", "lifecycle.model"],
    });
  });

  test("rejects unknown --only check IDs and active checks missing turboSlug", () => {
    expect(
      resolveFormalDispatch({
        argv: ["--only", "does.not.exist"],
        checks,
      }).kind,
    ).toBe("error");

    expect(
      resolveFormalDispatch({
        argv: ["--only", "unslugged.model"],
        checks,
      }).kind,
    ).toBe("error");
  });

  test("forwards Turbo flags even when bun run strips a leading -- separator", () => {
    expect(
      resolveFormalDispatch({
        argv: ["--continue"],
        checks,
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
    checks,
    argv: ["--only", "auth-policy.can", "--only", "blocked.model", "--only", "lifecycle.replay"],
  });
  expect(plan).toEqual({
    kind: "turbo",
    tasks: ["//#formal:replay:lifecycle"],
    skipped: ["auth-policy.can", "blocked.model"],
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
