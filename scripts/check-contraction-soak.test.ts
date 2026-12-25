import { describe, expect, test } from "bun:test";
import type { LedgerState, ReleaseManifest } from "@kvitbit/alchemy/release/ledger";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import {
  type CommandResult,
  checkLedger,
  type Decision,
  decide,
  formatInstant,
  type GitHubRequest,
  type GitHubResponse,
  ledgerSummary,
  type Mode,
  migrationPaths,
  type Prerequisite,
  type PullRequest,
  parseMode,
  promotionsFromLedger,
  type RunContext,
  run,
  runUrl,
  SoakError,
  type SoakPorts,
  soakingLabel,
  statusContext,
  truncate,
} from "./check-contraction-soak";

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const now = Date.parse("2026-12-08T12:00:00Z");
const prerequisite = Str.repeat("a", 40);
const prerequisiteRef = Str.slice(prerequisite, 0, 10);
const descendant = Str.repeat("d", 40);
const older = Str.repeat("0", 40);
const baseSha = Str.repeat("b", 40);
const headSha = Str.repeat("c", 40);
const repository = "KvitBit/KvitBit";
const context: RunContext = { repository, targetUrl: "https://example.test/run/1" };
const path = "packages/db/drizzle/20261208000000_drop_phone/migration.sql";
const contraction = `-- kvitbit:contract-after=${prerequisiteRef} reason=phone moved to contacts
ALTER TABLE customer DROP COLUMN phone;
`;

const ok = (stdout = ""): CommandResult => ({ stdout, stderr: "", exitCode: 0 });
const exit = (exitCode: number, stderr = ""): CommandResult => ({ stdout: "", stderr, exitCode });

const manifest = (releaseId: string, sourceSha?: string): ReleaseManifest => ({
  releaseId,
  imageDigest: `sha256:${Str.repeat("e", 64)}`,
  revision: `kvitbit-prod-server-${releaseId}`,
  ...(sourceSha !== undefined && { sourceSha }),
  inputs: {},
});

const idleLedger = (
  lkg: ReleaseManifest,
  history: readonly ReleaseManifest[] = [],
  promotedAt: Readonly<Record<string, number>> = {},
): LedgerState => ({
  phase: "idle",
  lkgManifest: lkg,
  candidateManifest: null,
  history: [...history],
  promotedAt: { ...promotedAt },
});

interface LabeledIssue {
  readonly number: number;
  readonly pull_request?: object;
}

interface Fixture {
  readonly pr?: PullRequest;
  readonly files?: Readonly<Record<string, string>>;
  readonly refs?: Readonly<Record<string, string>>;
  readonly ancestry?: readonly (readonly [string, string])[];
  readonly ledger?: LedgerState;
  readonly issues?: readonly LabeledIssue[];
  readonly current?: readonly { context: string; state: string; description: string }[];
  readonly labelResponses?: readonly number[];
  readonly fetchFails?: boolean;
}

const pullRequest = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  number: 7,
  state: "open",
  base: { sha: baseSha, ref: "main" },
  head: { sha: headSha, repo: { full_name: repository } },
  labels: [],
  ...overrides,
});
const labeled = pullRequest({ labels: [{ name: soakingLabel }] });

function fakeGit(fixture: Fixture, calls: string[][]) {
  const files = fixture.files ?? {};
  return (args: readonly string[]) =>
    Effect.sync((): CommandResult => {
      calls.push([...args]);
      const [command, first = "", , third = "", fourth = ""] = args;
      if (command === "fetch") return fixture.fetchFails === true ? exit(128, "denied") : ok();
      if (command === "diff")
        return ok(
          Arr.join(
            Arr.map(Rec.keys(files), (file) => `${file}\0`),
            "",
          ),
        );
      if (command === "show") return ok(files[Str.slice(first, headSha.length + 1)] ?? "");
      if (command === "rev-parse") {
        const sha = fixture.refs?.[Str.replace(fourth, "^{commit}", "")];
        return sha === undefined ? exit(1) : ok(`${sha}\n`);
      }
      const ancestor = args[2] ?? "";
      const known = Arr.some(fixture.ancestry ?? [], ([a, b]) => a === ancestor && b === third);
      return known ? ok() : exit(1);
    });
}

function fakeGitHub(fixture: Fixture, requests: GitHubRequest[]) {
  const labelResponses = [...(fixture.labelResponses ?? [])];
  const respond = (request: GitHubRequest): GitHubResponse => {
    const route = Str.replace(request.path, `repos/${repository}/`, "");
    if (request.method === "POST" && Str.startsWith("statuses/")(route)) {
      return { status: 201, body: {} };
    }
    if (request.method === "POST" && route === "labels") return { status: 201, body: {} };
    if (request.method === "POST") return { status: labelResponses.shift() ?? 200, body: [] };
    if (request.method === "DELETE") return { status: 404, body: {} };
    if (Str.startsWith("pulls/")(route)) {
      return fixture.pr === undefined
        ? { status: 500, body: {} }
        : { status: 200, body: fixture.pr };
    }
    if (Str.startsWith("issues?")(route)) return { status: 200, body: fixture.issues ?? [] };
    if (Str.startsWith("commits/")(route)) {
      return { status: 200, body: { statuses: fixture.current ?? [] } };
    }
    return { status: 404, body: {} };
  };
  return (request: GitHubRequest) =>
    Effect.sync(() => {
      requests.push(request);
      return respond(request);
    });
}

function fake(fixture: Fixture) {
  const requests: GitHubRequest[] = [];
  const gitCalls: string[][] = [];
  const ports: SoakPorts = {
    git: fakeGit(fixture, gitCalls),
    github: fakeGitHub(fixture, requests),
    readLedger: Effect.succeed(fixture.ledger),
  };
  return { ports, requests, gitCalls };
}

// The soak job before GCP auth: every ledger read fails as token acquisition did in CI.
const withoutLedgerAccess = <T extends { readonly ports: SoakPorts }>(harness: T) => {
  let reads = 0;
  const readLedger = Effect.suspend(() => {
    reads += 1;
    return Effect.fail(SoakError.make({ message: "Could not obtain GCS access token: denied" }));
  });
  return { ...harness, ports: { ...harness.ports, readLedger }, ledgerReads: () => reads };
};

const contracting = (fixture: Fixture = {}) =>
  fake({
    pr: pullRequest(),
    files: { [path]: contraction },
    refs: { [prerequisiteRef]: prerequisite },
    ancestry: [[prerequisite, descendant]],
    ...fixture,
  });

const execute = (ports: SoakPorts, mode: Mode = { kind: "pr", number: 7 }) =>
  Effect.andThen(TestClock.setTime(now), run(ports, context, mode)).pipe(
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  );

const touches = (requests: readonly GitHubRequest[], fragment: string) =>
  Arr.filter(requests, (request) => Str.includes(fragment)(request.path));

const statusBody = (requests: readonly GitHubRequest[]) =>
  Arr.findFirst(requests, (request) => Str.includes("/statuses/")(request.path))?.pipe(
    Option.map((request) => request.body),
    Option.getOrUndefined,
  );

const summary = (request: GitHubRequest) => `${request.method} ${request.path}`;

const lastSummary = (requests: readonly GitHubRequest[]) =>
  Arr.last(requests).pipe(
    Option.map(summary),
    Option.getOrElse(() => ""),
  );

describe("pure decisions", () => {
  test("migrationPaths keeps only Drizzle migration files", () => {
    const diff = `${path}\0packages/db/drizzle/meta/_journal.json\0packages/db/drizzle/x/y/migration.sql\0`;
    expect(migrationPaths(diff)).toEqual([path]);
  });

  test("formatInstant and truncate fit the commit status description", () => {
    expect(formatInstant(now)).toBe("2026-12-08T12:00Z");
    expect(truncate(Str.repeat("x", 140))).toHaveLength(140);
    const long = truncate(Str.repeat("y", 200));
    expect(long).toHaveLength(140);
    expect(Str.endsWith("…")(long)).toBe(true);
  });

  const promoted = (at: number): Prerequisite => ({
    kind: "promoted",
    ref: prerequisiteRef,
    sha: prerequisite,
    promotedAt: at,
  });

  test.each([
    { prerequisites: [], state: "success", description: "No schema contractions" },
    {
      prerequisites: [{ kind: "unresolved", ref: "abcd" }, promoted(0)],
      state: "failure",
      description: "Unknown contraction prerequisite abcd",
    },
    {
      prerequisites: [promoted(0), { kind: "unpromoted", ref: "abcdef12", sha: prerequisite }],
      state: "pending",
      description: "Waiting for production deploy of aaaaaaa",
    },
    {
      prerequisites: [promoted(now - day + 1)],
      state: "pending",
      description: "Waiting for 24h soak of aaaaaaa (eligible 2026-12-08T12:00Z)",
    },
    {
      prerequisites: [promoted(now - day)],
      state: "success",
      description: "Soak elapsed for aaaaaaa (since 2026-12-07T12:00Z)",
    },
  ] satisfies {
    prerequisites: Prerequisite[];
    state: Decision["state"];
    description: string;
  }[])("decide reports $state: $description", ({ prerequisites, state, description }) => {
    expect(decide({ prerequisites, now })).toEqual({
      state,
      description,
      soaking: state === "pending",
    });
  });

  test("promotionsFromLedger ignores non-idle ledgers and orders lkg before history", () => {
    const r2 = manifest("r2", descendant);
    const r1 = manifest("r1", older);
    expect(promotionsFromLedger(undefined)).toEqual([]);
    expect(
      promotionsFromLedger({
        phase: "rolling_out",
        lkgManifest: r1,
        candidateManifest: r2,
        history: [],
        promotedAt: { r1: now - day },
      }),
    ).toEqual([]);
    expect(promotionsFromLedger(idleLedger(r2, [r1], { r2: now - hour, r1: now - day }))).toEqual([
      { manifest: r2, promotedAt: now - hour },
      { manifest: r1, promotedAt: now - day },
    ]);
  });

  test("parseMode accepts a PR number or a sweep", async () => {
    expect(await Effect.runPromise(parseMode(["--pr", "12"]))).toEqual({ kind: "pr", number: 12 });
    expect(await Effect.runPromise(parseMode(["--sweep"]))).toEqual({ kind: "sweep" });
    expect(await Effect.runPromise(parseMode(["--check-ledger"]))).toEqual({
      kind: "check-ledger",
    });
  });

  test.each([
    [[]],
    [["--pr", "1", "--sweep"]],
    [["--sweep", "--check-ledger"]],
    [["--pr", "1", "--check-ledger"]],
    [["--pr", "0"]],
    [["--pr", "x"]],
    [["--bogus"]],
  ])("parseMode rejects %j", async (args) => {
    await expect(parseMode(args).pipe(Effect.runPromise)).rejects.toThrow("Usage");
  });

  test("runUrl links the workflow run only when one exists", () => {
    const server = "https://github.com";
    expect(runUrl({ server, repository, runId: Option.some("9") })).toBe(
      "https://github.com/KvitBit/KvitBit/actions/runs/9",
    );
    expect(runUrl({ server, repository, runId: Option.none() })).toBeUndefined();
  });
});

describe("pull request evaluation against authoritative GCS ledger", () => {
  test("a PR without contractions succeeds, drops a stale soaking label, and never scrapes GitHub Deployments", async () => {
    const { ports, requests } = fake({
      pr: labeled,
      files: { [path]: "ALTER TABLE customer ADD COLUMN phone text;\n" },
    });
    expect(await execute(ports)).toBe(0);
    expect(touches(requests, "/statuses/")).toEqual([
      {
        method: "POST",
        path: `repos/${repository}/statuses/${headSha}`,
        body: {
          state: "success",
          context: statusContext,
          description: "No schema contractions",
          target_url: context.targetUrl,
        },
      },
    ]);
    expect(touches(requests, "deployments")).toEqual([]);
    expect(Arr.last(requests).pipe(Option.getOrUndefined)).toEqual({
      method: "DELETE",
      path: `repos/${repository}/issues/7/labels/contraction%3Asoaking`,
    });
  });

  test("an unpromoted or rolling_out ledger is not a completed promotion", async () => {
    const r5 = manifest("r5", descendant);
    const { ports, requests } = contracting({
      ledger: {
        phase: "rolling_out",
        lkgManifest: manifest("r4", older),
        candidateManifest: r5,
        history: [],
      },
      labelResponses: [422, 200],
    });
    expect(await execute(ports)).toBe(0);
    expect(touches(requests, "deployments")).toEqual([]);
    expect(statusBody(requests)).toMatchObject({
      state: "pending",
      description: "Waiting for production deploy of aaaaaaa",
    });
    expect(Arr.map(Arr.takeRight(requests, 3), summary)).toEqual([
      `POST repos/${repository}/issues/7/labels`,
      `POST repos/${repository}/labels`,
      `POST repos/${repository}/issues/7/labels`,
    ]);
  });

  test("a promoted descendant waits for 24h from the earliest promotion in the unbroken run", async () => {
    const r9 = manifest("r9", descendant);
    const r4 = manifest("r4", descendant);
    const { ports, requests } = contracting({
      ledger: idleLedger(r9, [r4], { r9: now - hour, r4: now - day + hour }),
      pr: labeled,
    });
    expect(await execute(ports)).toBe(0);
    expect(touches(requests, "deployments")).toEqual([]);
    expect(statusBody(requests)).toMatchObject({
      state: "pending",
      description: "Waiting for 24h soak of aaaaaaa (eligible 2026-12-08T13:00Z)",
    });
    expect(lastSummary(requests)).toContain("/statuses/");
  });

  test("a promoted descendant passes once 24h have elapsed", async () => {
    const r9 = manifest("r9", descendant);
    const r4 = manifest("r4", descendant);
    const { ports, requests } = contracting({
      ledger: idleLedger(r9, [r4], { r9: now - hour, r4: now - day }),
      pr: labeled,
    });
    expect(await execute(ports)).toBe(0);
    expect(touches(requests, "deployments")).toEqual([]);
    expect(statusBody(requests)).toMatchObject({
      state: "success",
      description: "Soak elapsed for aaaaaaa (since 2026-12-07T12:00Z)",
    });
    expect(lastSummary(requests)).toStartWith("DELETE");
  });

  test("a rollback below the prerequisite restarts the soak", async () => {
    const r10 = manifest("r10", older);
    const r4 = manifest("r4", descendant);
    const rolledBack = contracting({
      ledger: idleLedger(r10, [r4], { r10: now - 2 * hour, r4: now - 2 * day }),
    });
    expect(await execute(rolledBack.ports)).toBe(0);
    expect(statusBody(rolledBack.requests)).toMatchObject({
      state: "pending",
      description: "Waiting for production deploy of aaaaaaa",
    });

    const r11 = manifest("r11", descendant);
    const redeployed = contracting({
      ledger: idleLedger(r11, [r10, r4], {
        r11: now - 3 * hour,
        r10: now - 5 * hour,
        r4: now - 2 * day,
      }),
    });
    expect(await execute(redeployed.ports)).toBe(0);
    expect(statusBody(redeployed.requests)).toMatchObject({
      state: "pending",
      description: "Waiting for 24h soak of aaaaaaa (eligible 2026-12-09T09:00Z)",
    });
  });

  test("an unchanged status is not posted again", async () => {
    const { ports, requests } = contracting({
      pr: labeled,
      current: [
        { context: "other", state: "success", description: "x" },
        {
          context: statusContext,
          state: "pending",
          description: "Waiting for production deploy of aaaaaaa",
        },
      ],
    });
    expect(await execute(ports)).toBe(0);
    expect(touches(requests, "/statuses/")).toEqual([]);
    expect(Arr.map(requests, (request) => request.method)).not.toContain("POST");
  });

  test("abbreviations of one commit count as one prerequisite", async () => {
    const second = "packages/db/drizzle/20261208000001_drop_fax/migration.sql";
    const { ports, requests } = contracting({
      files: {
        [path]: contraction,
        [second]: `-- kvitbit:contract-after=${prerequisite} reason=fax unused\nALTER TABLE customer DROP COLUMN fax;\n`,
      },
      refs: { [prerequisiteRef]: prerequisite, [prerequisite]: prerequisite },
    });
    expect(await execute(ports)).toBe(0);
    expect(statusBody(requests)).toMatchObject({
      description: "Waiting for production deploy of aaaaaaa",
    });
  });

  test("a ledger serving an older SHA does not count", async () => {
    const r3 = manifest("r3", older);
    const { ports, requests } = contracting({
      ledger: idleLedger(r3, [], { r3: now - 2 * day }),
    });
    expect(await execute(ports)).toBe(0);
    expect(statusBody(requests)).toMatchObject({ state: "pending" });
  });

  test("an unresolvable prerequisite fails the status", async () => {
    const { ports, requests } = contracting({ refs: {} });
    expect(await execute(ports)).toBe(0);
    expect(statusBody(requests)).toMatchObject({
      state: "failure",
      description: `Unknown contraction prerequisite ${prerequisiteRef}`,
    });
  });

  test.each([
    pullRequest({ head: { sha: headSha, repo: { full_name: "someone/KvitBit" } } }),
    pullRequest({ head: { sha: headSha, repo: null } }),
    pullRequest({ state: "closed" }),
  ])("fork and closed PRs are skipped without writes (%#)", async (pr) => {
    const { ports, requests, gitCalls } = contracting({ pr });
    expect(await execute(ports)).toBe(0);
    expect(Arr.map(requests, (request) => request.method)).toEqual(["GET"]);
    expect(gitCalls).toEqual([]);
  });

  test("GitHub and git errors are reported per PR", async () => {
    expect(await execute(fake({}).ports)).toBe(1);
    expect(await execute(contracting({ fetchFails: true }).ports)).toBe(1);
  });
});

describe("lazy ledger reads", () => {
  test("a PR without contractions publishes success without reading the ledger", async () => {
    const { ports, requests, ledgerReads } = withoutLedgerAccess(fake({ pr: pullRequest() }));
    expect(await execute(ports)).toBe(0);
    expect(ledgerReads()).toBe(0);
    expect(statusBody(requests)).toMatchObject({
      state: "success",
      description: "No schema contractions",
    });
  });

  test("an unresolved prerequisite publishes failure without reading the ledger", async () => {
    const { ports, requests, ledgerReads } = withoutLedgerAccess(contracting({ refs: {} }));
    expect(await execute(ports)).toBe(0);
    expect(ledgerReads()).toBe(0);
    expect(statusBody(requests)).toMatchObject({
      state: "failure",
      description: `Unknown contraction prerequisite ${prerequisiteRef}`,
    });
  });

  test("an empty sweep never reads the ledger", async () => {
    const { ports, ledgerReads } = withoutLedgerAccess(fake({}));
    expect(await execute(ports, { kind: "sweep" })).toBe(0);
    expect(ledgerReads()).toBe(0);
  });

  test("a resolved prerequisite reads the ledger once and publishes nothing when it fails", async () => {
    const { ports, requests, ledgerReads } = withoutLedgerAccess(contracting());
    expect(await execute(ports)).toBe(1);
    expect(ledgerReads()).toBe(1);
    expect(touches(requests, "/statuses/")).toEqual([]);
  });
});

describe("sweep", () => {
  test("exits without work when no PR is soaking", async () => {
    const { ports, requests } = fake({});
    expect(await execute(ports, { kind: "sweep" })).toBe(0);
    expect(Arr.map(requests, summary)).toEqual([
      `GET repos/${repository}/issues?state=open&labels=contraction%3Asoaking&per_page=100`,
    ]);
  });

  test("re-evaluates labeled pull requests and ignores labeled issues", async () => {
    const { ports, requests } = contracting({
      issues: [{ number: 7, pull_request: {} }, { number: 8 }],
      pr: labeled,
    });
    expect(await execute(ports, { kind: "sweep" })).toBe(0);
    expect(touches(requests, "/pulls/")).toHaveLength(1);
    expect(touches(requests, "deployments")).toEqual([]);
    expect(statusBody(requests)).toMatchObject({ state: "pending" });
  });
});

describe("ledger probe", () => {
  const location = "gs://bucket/release/prod.json";
  const r1 = manifest("r1", older);
  const r2 = manifest("r2", descendant);
  const r3 = manifest("r3");

  test("summarizes the serving release and the promotions the soak check can date", () => {
    expect(ledgerSummary(idleLedger(r3, [r2, r1], { r3: now, r2: now - day }))).toEqual([
      "Phase: idle",
      "Serving release: r3",
      "Serving source: unrecorded",
      `Serving since: ${formatInstant(now)}`,
      "Recorded promotions: 2",
      "Releases the soak check can date (newest unbroken run): 0 of 3",
    ]);
  });

  test("counts only the newest unbroken run of dated releases, as the soak walk does", () => {
    const r0 = manifest("r0", older);
    const lines = ledgerSummary(
      idleLedger(r2, [r1, r3, r0], { r2: now, r1: now - day, r0: now - 2 * day }),
    );
    expect(lines).toContain("Releases the soak check can date (newest unbroken run): 2 of 4");
  });

  test("reports a mid-release ledger as undatable without failing", () => {
    const rolling: LedgerState = {
      ...idleLedger(r2, [r1], { r2: now }),
      phase: "rolling_out",
      candidateManifest: r3,
    };
    expect(ledgerSummary(rolling)).toEqual([
      "Phase: rolling_out",
      "Serving release: r2",
      `Serving source: ${descendant}`,
      `Serving since: ${formatInstant(now)}`,
      "Recorded promotions: 1",
      "Releases the soak check can date (newest unbroken run): 0 of 2",
    ]);
  });

  test("reads the summary from a readable ledger", async () => {
    const lines = await Effect.runPromise(
      checkLedger({ location, read: Effect.succeed(idleLedger(r2, [], { r2: now })) }),
    );
    expect(lines[0]).toBe(`Read release ledger ${location}`);
    expect(lines).toContain("Serving release: r2");
  });

  test("the probe needs no GitHub token", async () => {
    const script = `${import.meta.dir}/check-contraction-soak.ts`;
    const probe = Bun.spawn([process.execPath, script, "--check-ledger"], {
      env: {},
      stdout: "pipe",
      stderr: "pipe",
    });
    const stderr = await new Response(probe.stderr).text();
    expect(await probe.exited).toBe(2);
    expect(stderr).toContain("ALCHEMY_STATE_BUCKET");
    expect(stderr).not.toContain("GITHUB_TOKEN");
  });

  test("fails when the ledger is missing or unreadable", async () => {
    await expect(
      Effect.runPromise(checkLedger({ location, read: Effect.undefined })),
    ).rejects.toThrow(`Release ledger ${location} does not exist`);
    await expect(
      Effect.runPromise(
        checkLedger({ location, read: Effect.fail(SoakError.make({ message: "403" })) }),
      ),
    ).rejects.toThrow("403");
  });
});
