import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import {
  type CommandResult,
  type Decision,
  type Deployment,
  type DeploymentStatus,
  decide,
  formatInstant,
  type GitHubRequest,
  type GitHubResponse,
  type Mode,
  migrationPaths,
  type Prerequisite,
  type PullRequest,
  parseMode,
  promotionOf,
  type RunContext,
  run,
  runUrl,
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
const statusesRoute = /^deployments\/(\d+)\/statuses/;

const ok = (stdout = ""): CommandResult => ({ stdout, stderr: "", exitCode: 0 });
const exit = (exitCode: number, stderr = ""): CommandResult => ({ stdout: "", stderr, exitCode });
const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));
const success = (at: number, description?: string | null): DeploymentStatus => ({
  state: "success",
  created_at: iso(at),
  description,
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
  readonly deployments?: readonly Deployment[];
  readonly statuses?: Readonly<Record<number, readonly DeploymentStatus[]>>;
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
    const statuses = statusesRoute.exec(route);
    if (statuses !== null) {
      return { status: 200, body: fixture.statuses?.[Number(statuses[1])] ?? [] };
    }
    return { status: 200, body: fixture.deployments ?? [] };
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
  };
  return { ports, requests, gitCalls };
}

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

  test("promotionOf takes the earliest success status that records a serving SHA", () => {
    expect(promotionOf([])).toBeUndefined();
    expect(
      promotionOf([
        { state: "in_progress", created_at: iso(now), description: descendant },
        { state: "success", created_at: "not a date", description: descendant },
        success(now - 2 * hour, "serving main"),
        success(now - 3 * hour, null),
      ]),
    ).toBeUndefined();
    expect(promotionOf([success(now, descendant), success(now - hour, older)])).toEqual({
      sha: older,
      promotedAt: now - hour,
    });
  });

  test("parseMode accepts a PR number or a sweep", async () => {
    expect(await Effect.runPromise(parseMode(["--pr", "12"]))).toEqual({ kind: "pr", number: 12 });
    expect(await Effect.runPromise(parseMode(["--sweep"]))).toEqual({ kind: "sweep" });
  });

  test.each([[[]], [["--pr", "1", "--sweep"]], [["--pr", "0"]], [["--pr", "x"]], [["--bogus"]]])(
    "parseMode rejects %j",
    async (args) => {
      await expect(parseMode(args).pipe(Effect.runPromise)).rejects.toThrow("Usage");
    },
  );

  test("runUrl links the workflow run only when one exists", () => {
    const server = "https://github.com";
    expect(runUrl({ server, repository, runId: Option.some("9") })).toBe(
      "https://github.com/KvitBit/KvitBit/actions/runs/9",
    );
    expect(runUrl({ server, repository, runId: Option.none() })).toBeUndefined();
  });
});

describe("pull request evaluation", () => {
  test("a PR without contractions succeeds and drops a stale soaking label", async () => {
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

  test("a deployment without a success status is not a promotion", async () => {
    const { ports, requests } = contracting({
      deployments: [{ id: 5, sha: descendant }],
      statuses: { 5: [{ state: "in_progress", created_at: iso(now - 2 * day) }] },
      labelResponses: [422, 200],
    });
    expect(await execute(ports)).toBe(0);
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

  const deployments = [
    { id: 9, sha: descendant },
    { id: 8, sha: older },
    { id: 4, sha: descendant },
  ];
  const latest = success(now - hour, descendant);

  test("a promoted descendant waits for 24h from its earliest success status", async () => {
    const { ports, requests } = contracting({
      deployments,
      statuses: { 4: [success(now - day + hour, descendant)], 9: [latest] },
      pr: labeled,
    });
    expect(await execute(ports)).toBe(0);
    expect(statusBody(requests)).toMatchObject({
      state: "pending",
      description: "Waiting for 24h soak of aaaaaaa (eligible 2026-12-08T13:00Z)",
    });
    expect(lastSummary(requests)).toContain("/statuses/");
    expect(touches(requests, "deployments/8/")).toHaveLength(1);
  });

  test("a promoted descendant passes once 24h have elapsed", async () => {
    const { ports, requests } = contracting({
      deployments,
      statuses: { 4: [success(now - day, descendant)], 9: [latest] },
      pr: labeled,
    });
    expect(await execute(ports)).toBe(0);
    expect(statusBody(requests)).toMatchObject({
      state: "success",
      description: "Soak elapsed for aaaaaaa (since 2026-12-07T12:00Z)",
    });
    expect(lastSummary(requests)).toStartWith("DELETE");
  });

  test("a rollback below the prerequisite restarts the soak", async () => {
    const rollback = { id: 10, sha: descendant };
    const first = { id: 4, sha: descendant };
    const rolledBack = contracting({
      deployments: [rollback, first],
      statuses: { 10: [success(now - 2 * hour, older)], 4: [success(now - 2 * day, descendant)] },
    });
    expect(await execute(rolledBack.ports)).toBe(0);
    expect(statusBody(rolledBack.requests)).toMatchObject({
      state: "pending",
      description: "Waiting for production deploy of aaaaaaa",
    });

    const redeployed = contracting({
      deployments: [{ id: 11, sha: descendant }, rollback, first],
      statuses: {
        11: [success(now - 3 * hour, descendant)],
        10: [success(now - 5 * hour, older)],
        4: [success(now - 2 * day, descendant)],
      },
    });
    expect(await execute(redeployed.ports)).toBe(0);
    expect(statusBody(redeployed.requests)).toMatchObject({
      state: "pending",
      description: "Waiting for 24h soak of aaaaaaa (eligible 2026-12-09T09:00Z)",
    });
  });

  test("an unchanged status is not posted again", async () => {
    const { ports, requests } = contracting({
      deployments: [],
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
      deployments: [],
    });
    expect(await execute(ports)).toBe(0);
    expect(statusBody(requests)).toMatchObject({
      description: "Waiting for production deploy of aaaaaaa",
    });
  });

  test("a deployment serving an older SHA does not count", async () => {
    const { ports, requests } = contracting({
      deployments: [{ id: 3, sha: descendant }],
      statuses: { 3: [success(now - 2 * day, older)] },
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
      deployments: [],
      pr: labeled,
    });
    expect(await execute(ports, { kind: "sweep" })).toBe(0);
    expect(touches(requests, "/pulls/")).toHaveLength(1);
    expect(statusBody(requests)).toMatchObject({ state: "pending" });
  });
});
