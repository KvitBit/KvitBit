import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { approvalAction } from "./approval";
import { claimedLabel, feedbackLabel } from "./pool";

const encodeJsonValue = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Fn.flow(encodeJsonValue, Result.getOrThrow);

const humanNeededInPattern = /human-needed|in a comment|pool to relay/i;

// Run the real CLI and SQLite with deterministic stand-ins for the external processes.
const fakeCommand = String.raw`
const [executable, ...args] = process.argv.slice(2);
const fixture = await Bun.file(Bun.env.ISSUE_POOL_FIXTURE).json();
const input = args.at(-1) === "-" ? await Bun.stdin.text() : undefined;
const { appendFile } = await import("node:fs/promises");
await appendFile(Bun.env.ISSUE_POOL_LOG, JSON.stringify({ executable, args, input }) + "\n");
const output = (value) => process.stdout.write(JSON.stringify(value));
const claimLabel = "pool:claimed";
const updateLabels = async (number, change) => {
  const issue = fixture.issues.find((item) => item.number === Number(number));
  if (issue) issue.labels = change(issue.labels);
  await Bun.write(Bun.env.ISSUE_POOL_FIXTURE, JSON.stringify(fixture));
};

switch (executable) {
  case "gh": {
    const path = ["--paginate", "--method"].includes(args[3]) ? args[5] : args[3];
    const repo = fixture.repository ?? { id: 100, full_name: "KvitBit/KvitBit", owner: { id: 1 } };
    const base = "repos/" + repo.full_name;
    if (fixture.githubFailure) process.exit(67);
    if (path === base || (fixture.aliases ?? []).includes(path)) {
      output(repo);
    } else if (fixture.otherRepositories?.[path]) {
      output(fixture.otherRepositories[path]);
    } else if (path.startsWith(base + "/issues?")) {
      output([fixture.issues, fixture.moreIssues ?? []]);
    } else if (path.startsWith(base + "/labels?")) {
      output([[{ name: claimLabel }]]);
    } else if (path.startsWith(base + "/pulls?")) {
      output((fixture.branchPRs ?? []).some((number) => path.includes("issue-" + number + "&")) ? [{}] : []);
    } else if (path === "graphql") {
      const number = Number(args.at(-1).split("=")[1]);
      output({ data: { repository: { issue: { closedByPullRequestsReferences: {
        nodes: (fixture.linkedPRs ?? []).includes(number) ? [{ state: "OPEN" }] : [],
      } } } } });
    } else {
      const [number, resource] = path.slice((base + "/issues/").length).split("/");
      if (resource === "labels" && args[4] === "POST") {
        if (fixture.claimFailure) process.exit(68);
        const label = args.at(-1).slice("labels[]=".length);
        if (label !== claimLabel) {
          if (fixture.parkFailure && label === "awaiting-approval") {
            await updateLabels(number, (labels) => [...labels, { name: label }]);
            process.exit(73);
          }
          if (fixture.replaceApprovalOnPark && label === "awaiting-approval") {
            fixture.approvalEvent = 10005;
          }
          await updateLabels(number, (labels) => [...labels, { name: label }]);
          output([{ name: label }]);
          break;
        }
        if (fixture.claimApprovalRace) {
          await updateLabels(number, (labels) => [...labels, { name: claimLabel }, { name: "approval-needed" }]);
        }
        output(fixture.claimApprovalRace ? [{ name: claimLabel }, { name: "approval-needed" }, { name: "awaiting-approval" }] : [{ name: claimLabel }]);
      } else if (resource === "comments" && args[4] === "POST") {
        if (fixture.commentFailure) process.exit(74);
        output({ id: 1 });
      } else if (resource?.startsWith("events?")) {
        output([[{ id: fixture.approvalEvent ?? 10004, event: "labeled", label: { name: "approval-needed" } }]]);
      } else if (args[4] === "DELETE" && resource === "labels") {
        if (fixture.claimCleanupFailure) process.exit(71);
        await updateLabels(number, (labels) => labels.filter(({ name }) => name !== decodeURIComponent(path.split("/").at(-1))));
        output(null);
      } else if (path === base + "/issues/" + number && /^\d+$/.test(number)) {
        output([...fixture.issues, ...(fixture.moreIssues ?? [])].find((issue) => issue.number === Number(number)));
      } else {
        process.exit(90);
      }
    }
    break;
  }
  case "git": {
    if (args.slice(2).join(" ") === "remote get-url origin") {
      process.stdout.write(fixture.origins?.[args[1]] ?? fixture.origin ?? "git@github.com:KvitBit/KvitBit.git");
    } else if (args[2] === "fetch") {
      if (fixture.fetchFailure) process.exit(69);
    } else if (args[2] === "for-each-ref") {
      process.stdout.write((fixture.branches ?? []).map((branch) => "refs/heads/" + branch).join("\n"));
    } else {
      process.exit(91);
    }
    break;
  }
  case "t3": {
    if (args[1] === "show") {
      const thread = fixture.threads.find(({ threadId }) => threadId === args.at(-1));
      if (fixture.closeOnShow) {
        fixture.issues[0].state = "closed";
        await Bun.write(Bun.env.ISSUE_POOL_FIXTURE, JSON.stringify(fixture));
      }
      output({ thread, messages: args[3] === "0" ? [] : (thread.messages ?? []).slice(-Number(args[3])) });
    } else if (args[1] === "send") {
      output({ threadId: args.at(-2) });
    } else if (args[1] === "start") {
      if (fixture.startFailure) process.exit(70);
      if (args[3].startsWith("Issue pool notice")) {
        if (fixture.noticeFailure) process.exit(75);
        output({ threadId: "orphan-notice" });
        break;
      }
      output({ threadId: (args[7].includes("/approval-") ? "brief-" : "worker-") + args[7].split("-").at(-1) });
    } else {
      process.exit(92);
    }
    break;
  }
}
`;

const service = fileURLToPath(new URL("./service.ts", import.meta.url));
interface FixtureIssue {
  number: number;
  state: string;
  labels: { name: string }[];
  assignees: { login: string }[];
  pull_request?: { url?: string };
}

const issue = (number: number, ...labels: string[]): FixtureIssue => ({
  number,
  state: "open",
  labels: Arr.map([feedbackLabel, ...labels], (name) => ({ name })),
  assignees: [],
});
const thread = (
  number: number,
  title = `Kvitbit issue #${number}`,
  repoId: number | null = 100,
) => ({
  threadId: `worker-${number}`,
  title,
  branch: `issue-pool/issue-${number}`,
  projectId: "test-project",
  parentThreadId: null,
  messages: [
    {
      role: "user",
      text: `$full-send\n\n${repoId === null ? "" : `<!-- issue-pool-repository-id:${repoId} -->\n\n`}Own https://github.com/KvitBit/KvitBit/issues/${number} through investigation.`,
    },
  ],
});
interface Call {
  executable: string;
  args: string[];
  input?: string;
}

const outputSchema = Schema.Struct({
  apply: Schema.Boolean,
  repo: Schema.String,
  plannedAssignments: Schema.Array(Schema.Int),
  started: Schema.Array(Schema.Int),
  adopted: Schema.Array(Schema.Int),
  orphanedLaunches: Schema.Array(
    Schema.Struct({
      issue: Schema.Int,
      slot: Schema.Int,
      capacityReclaimed: Schema.Boolean,
      branchExists: Schema.Boolean,
    }),
  ),
  failures: Schema.Array(
    Schema.Struct({
      issue: Schema.Int,
      operation: Schema.Literal("assignment"),
      reason: Schema.String,
    }),
  ),
});
type Output = typeof outputSchema.Type;
const decodeOutput = Fn.flow(
  Schema.decodeResult(Schema.fromJsonString(outputSchema)),
  Result.getOrThrow,
);
const decodeCall = Fn.flow(
  Schema.decodeResult(
    Schema.fromJsonString(
      Schema.Struct({
        executable: Schema.String,
        args: Schema.String.pipe(Schema.Array, Schema.mutable),
        input: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  Result.getOrThrow,
);

const [fs, fixturePathService] = Effect.all([FileSystem.FileSystem, Path.Path], {
  concurrency: "unbounded",
}).pipe(Effect.provide(BunServices.layer), Effect.runSync);
const { join } = fixturePathService;

interface FixtureRepository {
  id: number;
  full_name: string;
  owner: { id: number; type?: string };
}

interface Fixture {
  activeWorkers?: string[];
  activeCouncil?: boolean;
  finishedApproval?: {
    event: number;
    councilRole?: string;
    verdict?: string;
    councilMembers?: number;
    latestRunStatus?: string;
    result?: string;
  };
  aliases?: string[];
  branchPRs?: number[];
  branches?: string[];
  claimFailure?: boolean;
  commentFailure?: boolean;
  noticeFailure?: boolean;
  parkFailure?: boolean;
  closeOnShow?: boolean;
  replaceApprovalOnPark?: boolean;
  claimApprovalRace?: boolean;
  claimCleanupFailure?: boolean;
  approvalEvent?: number;
  fetchFailure?: boolean;
  githubFailure?: boolean;
  issues?: ReturnType<typeof issue>[];
  linkedPRs?: number[];
  moreIssues?: ReturnType<typeof issue>[];
  origin?: string;
  origins?: Record<string, string>;
  otherRepositories?: Record<string, FixtureRepository>;
  repository?: FixtureRepository;
  startFailure?: boolean;
  registryMessages?: { threadId: string; role: string; text: string; createdBy?: string }[];
  threads?: (ReturnType<typeof thread> & { archived?: boolean })[];
}

async function withCli(
  testCase: (cli: {
    project: string;
    state: string;
    setFixture(fixture: Fixture): Promise<void>;
    run(...args: string[]): Promise<{
      status: number;
      result: Output | null;
      stderr: string;
      calls: Call[];
    }>;
  }) => Promise<void>,
): Promise<void> {
  const project = await Effect.runPromise(fs.makeTempDirectory({ prefix: "kvitbit-issue-pool-" }));
  const fixturePath = join(project, "github-and-t3.json");
  const fake = join(project, "fake.mjs");
  const bin = join(project, "bin");
  const state = join(project, "db", "pool.sqlite");
  const t3Home = join(project, "t3");
  const t3State = join(t3Home, "userdata");
  await Effect.runPromise(fs.makeDirectory(t3State, { recursive: true }));
  const registry = new Database(join(t3State, "statev2.sqlite"));
  let runId = 0;
  try {
    registry.exec(`
      CREATE TABLE projection_projects (
        project_id TEXT, workspace_root TEXT, deleted_at TEXT, archived_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_runs (
        thread_id TEXT, completed_at TEXT, run_id TEXT, status TEXT, ordinal INTEGER
      );
      CREATE TABLE orchestration_v2_projection_messages (
        thread_id TEXT, run_id TEXT, role TEXT, streaming INTEGER,
        created_at TEXT, message_id TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_subagents (
        subagent_id TEXT, thread_id TEXT, child_thread_id TEXT, completed_at TEXT,
        origin TEXT, status TEXT, payload_json TEXT, started_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT, project_id TEXT, payload_json TEXT, deleted_at TEXT, archived_at TEXT
      );
    `);
    await Effect.runPromise(fs.makeDirectory(join(t3Home, "worktrees")));
    registry.run("INSERT INTO projection_projects VALUES (?, ?, NULL, NULL)", [
      "test-project",
      project,
    ]);
    await Effect.runPromise(fs.makeDirectory(bin));
    await Effect.runPromise(fs.writeFileString(fake, fakeCommand));
    await Promise.all(
      Arr.map(["gh", "git", "t3"], async (command) => {
        const path = join(bin, command);
        await Effect.runPromise(
          fs.writeFileString(
            path,
            `#!/bin/sh\nexec "$ISSUE_POOL_TEST_BUN" "$ISSUE_POOL_TEST_FAKE" ${command} "$@"\n`,
          ),
        );
        await Effect.runPromise(fs.chmod(path, 0o700));
      }),
    );
    await testCase({
      project,
      state,
      async setFixture(fixture) {
        await Effect.runPromise(fs.writeFileString(fixturePath, encodeJson(fixture)));
        registry.exec("DELETE FROM orchestration_v2_projection_threads");
        registry.exec("DELETE FROM orchestration_v2_projection_runs");
        registry.exec("DELETE FROM orchestration_v2_projection_messages");
        registry.exec("DELETE FROM orchestration_v2_projection_subagents");
        if (fixture.activeCouncil === true) {
          registry.run(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, NULL, NULL)",
            ["deciding-worker", "test-project", encodeJson({ branch: "issue-pool/approval-99" })],
          );
          registry.run(
            "INSERT INTO orchestration_v2_projection_subagents             (subagent_id, thread_id, child_thread_id, completed_at) VALUES (?, ?, ?, ?)",
            ["council-launch", "deciding-worker", "council-thread", null],
          );
          registry.run(
            "INSERT INTO orchestration_v2_projection_runs (thread_id, completed_at) VALUES (?, NULL)",
            ["council-thread"],
          );
        }
        const finished = fixture.finishedApproval;
        if (finished !== undefined) {
          const threadId = `brief-${finished.event}`;
          registry.run(
            "INSERT INTO orchestration_v2_projection_runs (thread_id, completed_at) VALUES (?, 'done')",
            [threadId],
          );
          if (finished.councilRole !== undefined) {
            registry.run(
              "INSERT INTO orchestration_v2_projection_subagents VALUES ('council-task', ?,  'council-child', 'done', 'app_owned', 'completed', ?, 'start')",
              [
                threadId,
                encodeJson({
                  prompt: `<t3-subagent-profile role="${finished.councilRole}">`,
                  result: finished.result ?? finished.verdict,
                }),
              ],
            );
            registry.run(
              "INSERT INTO orchestration_v2_projection_threads VALUES ('council-child', 'test-project', ?, NULL, NULL)",
              [
                encodeJson({
                  lineage: { parentThreadId: threadId, relationshipToParent: "subagent" },
                }),
              ],
            );
            registry.run(
              "INSERT INTO orchestration_v2_projection_runs VALUES ('council-child', 'done', 'verdict-run', 'completed', 1)",
            );
            registry.run(
              "INSERT INTO orchestration_v2_projection_messages VALUES ('council-child', 'verdict-run', 'assistant', 0, 'done', 'verdict', ?)",
              [encodeJson({ text: finished.verdict })],
            );
            if (finished.latestRunStatus !== undefined) {
              registry.run(
                "INSERT INTO orchestration_v2_projection_runs VALUES ('council-child', 'done', 'latest-run', ?, 2)",
                [finished.latestRunStatus],
              );
            }
            for (const member of Arr.makeBy(finished.councilMembers ?? 0, (index) => index)) {
              registry.run(
                "INSERT INTO orchestration_v2_projection_threads VALUES (?, 'test-project', ?, NULL, NULL)",
                [
                  `member-thread-${member}`,
                  encodeJson({
                    lineage: { parentThreadId: "council-child", relationshipToParent: "subagent" },
                  }),
                ],
              );
              registry.run(
                "INSERT INTO orchestration_v2_projection_subagents VALUES (?,  'council-child', ?, 'done', 'app_owned', 'completed', ?, 'start')",
                [
                  `member-task-${member}`,
                  `member-thread-${member}`,
                  encodeJson({ prompt: `<t3-subagent-profile role="council-member-${member}">` }),
                ],
              );
            }
          }
        }
        for (const [index, message] of Arr.map(
          fixture.registryMessages ?? [],
          (item, position) => [position, item] as const,
        )) {
          registry.run(
            "INSERT INTO orchestration_v2_projection_messages VALUES (?, 'run', ?, 0, ?, ?, ?)",
            [
              message.threadId,
              message.role,
              `t${1000 + index}`,
              `m${index}`,
              encodeJson({ text: message.text, createdBy: message.createdBy }),
            ],
          );
        }
        for (const id of fixture.activeWorkers ?? []) {
          registry.run(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, NULL, NULL)",
            [id, "test-project", encodeJson({ branch: "issue-pool/issue-99" })],
          );
          registry.run(
            "INSERT INTO orchestration_v2_projection_runs (thread_id, completed_at) VALUES (?, NULL)",
            [id],
          );
        }
        for (const { threadId, branch, archived } of fixture.threads ?? []) {
          registry.run(
            "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, NULL, ?)",
            [
              threadId,
              "test-project",
              encodeJson({ branch }),
              archived !== undefined ? "2026-11-27" : null,
            ],
          );
        }
      },
      async run(...args) {
        const log = join(project, `calls-${runId++}.jsonl`);
        await Effect.runPromise(fs.writeFileString(log, ""));
        const child = Bun.spawn(
          [
            process.execPath,
            service,
            "--project",
            project,
            "--min-memory-mib",
            "1",
            "--min-disk-mib",
            "1",
            "--max-load-per-cpu-percent",
            "10000",
            ...args,
          ],
          {
            env: {
              ...Bun.env,
              PATH: `${bin}:${Bun.env["PATH"]}`,
              ISSUE_POOL_FIXTURE: fixturePath,
              ISSUE_POOL_LOG: log,
              ISSUE_POOL_TEST_BUN: process.execPath,
              ISSUE_POOL_TEST_FAKE: fake,
              T3CODE_HOME: t3Home,
            },
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const [status, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        const calls: Call[] = Arr.map(
          Arr.filter(
            Str.split(Str.trim(await Effect.runPromise(fs.readFileString(log))), "\n"),
            Boolean,
          ),
          (line) => decodeCall(line),
        );
        return {
          status,
          result: Str.startsWith("{")(stdout) ? decodeOutput(stdout) : null,
          stderr,
          calls,
        };
      },
    });
  } finally {
    registry.close();
    await Effect.runPromise(fs.remove(project, { recursive: true, force: true }));
  }
}

const starts = (calls: Call[]) =>
  Arr.filter(calls, ({ executable, args }) => executable === "t3" && args[1] === "start");
const writes = (calls: Call[]) =>
  Arr.filter(
    calls,
    ({ executable, args }) =>
      (executable === "git" && args[2] === "fetch") ||
      (executable === "gh" && args.includes("--method")) ||
      (executable === "t3" && ["start", "send"].includes(args[1] ?? "")),
  );

test(
  "defaults to a read-only, capped plan across GitHub pages",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      await setFixture({
        issues: [issue(9), { ...issue(2), pull_request: {} }],
        moreIssues: [issue(7), { ...issue(1), labels: [] }, issue(4)],
      });
      const pass = await run("--state", state);
      expect(pass.status, pass.stderr).toBe(0);
      expect(pass.result).toMatchObject({
        apply: false,
        repo: "KvitBit/KvitBit",
        plannedAssignments: [4, 7],
        started: [],
      });
      expect(writes(pass.calls)).toEqual([]);
      expect(await Bun.file(state).exists()).toBe(false);
    }),
  30_000,
);

test(
  "claims before starting, fetches once, and deduplicates across passes",
  () =>
    withCli(async ({ project, run, setFixture, state }) => {
      await setFixture({ issues: [issue(9), issue(8), issue(7), issue(6)] });
      const pass = await run("--apply", "--state", state);
      expect(pass.status, pass.stderr).toBe(0);
      expect(pass.result?.started).toEqual([6, 7]);
      const effects = writes(pass.calls);
      expect(Arr.map(effects, ({ executable }) => executable)).toEqual([
        "git",
        "gh",
        "t3",
        "gh",
        "t3",
      ]);
      expect(effects[0]?.args).toEqual(["-C", project, "fetch", "origin", "main"]);
      expect(effects[1]?.args).toContain("repos/KvitBit/KvitBit/issues/6/labels");
      expect(starts(pass.calls)[0]).toMatchObject({
        args: [
          "thread",
          "start",
          "--title",
          "Kvitbit issue #6",
          "--worktree",
          "origin/main",
          "--branch",
          "issue-pool/issue-6",
          "--log-level",
          "none",
          "--json",
          "test-project",
          "-",
        ],
      });
      const brief = starts(pass.calls)[0]?.input;
      expect(brief).toStartWith("$full-send\n");
      for (const text of [
        "<!-- issue-pool-repository-id:100 -->",
        "https://github.com/KvitBit/KvitBit/issues/6",
        "Fixes #6",
        "AGENTS.md",
        "verify-*",
        "ask directly in this T3 Code session",
        "interactive user input",
        "ask in the thread so the user can reply here",
        "request_secret",
        "Leave this thread open and unsnoozed",
        "t3_thread_organize",
      ]) {
        expect(brief).toContain(text);
      }

      expect(brief).not.toMatch(humanNeededInPattern);

      const before = await Bun.file(state).bytes();
      const dry = await run("--state", state);
      expect(dry.result?.plannedAssignments).toEqual([8, 9]);
      expect(writes(dry.calls)).toEqual([]);
      expect(await Bun.file(state).bytes()).toEqual(before);
      const next = await run("--apply", "--state", state, "--max-workers", "1");
      expect(next.result?.started).toEqual([8]);
      expect(starts(next.calls)).toHaveLength(1);
    }),
  30_000,
);

test(
  "skips claims, open PRs, assignees and known T3 threads",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      await setFixture({
        issues: [
          issue(1, claimedLabel),
          issue(2),
          issue(3),
          issue(4, claimedLabel),
          issue(5),
          { ...issue(6), assignees: [{ login: "owner" }] },
        ],
        linkedPRs: [2],
        branchPRs: [3],
        threads: [thread(4), thread(5, "Renamed worker")],
      });
      const pass = await run("--apply", "--state", state);
      expect(pass.status, pass.stderr).toBe(0);
      expect(pass.result).toMatchObject({ plannedAssignments: [], started: [], adopted: [4, 5] });
      expect(writes(pass.calls)).toEqual([]);
    }),
  30_000,
);

test(
  "ignores existing reply reservations in dry-run and apply",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const worker = thread(4);
      await setFixture({ issues: [issue(4, claimedLabel)], threads: [worker] });
      const adopted = await run("--apply", "--state", state);
      expect(adopted.status).toBe(0);
      expect(adopted.result?.adopted).toEqual([4]);
      expect(writes(adopted.calls)).toEqual([]);

      const db = new Database(state);
      try {
        db.exec(`
        CREATE TABLE worker_reply (
          repo_id INTEGER NOT NULL,
          comment_id INTEGER NOT NULL,
          issue INTEGER NOT NULL,
          question_id INTEGER NOT NULL,
          thread_id TEXT NOT NULL,
          accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted IN (0, 1)),
          PRIMARY KEY (repo_id, comment_id)
        ) STRICT;
        INSERT INTO worker_reply VALUES (100, 22, 4, 21, 'worker-4', 0);
      `);
        const before = await Bun.file(state).bytes();
        for (const apply of [false, true]) {
          const pass = await run("--state", state, ...(apply ? ["--apply"] : []));
          expect(pass.status, pass.stderr).toBe(0);
          expect(pass.result).toEqual({
            apply,
            repo: "KvitBit/KvitBit",
            plannedAssignments: [],
            started: [],
            adopted: [],
            failures: [],
            orphanedLaunches: [],
          });
          expect(Arr.map(pass.calls, ({ executable, args }) => [executable, args.at(-1)])).toEqual([
            ["gh", "repos/KvitBit/KvitBit"],
            ["git", "origin"],
            ["gh", "repos/KvitBit/KvitBit/issues?state=open&labels=visual-feedback&per_page=100"],
            ["gh", "repos/KvitBit/KvitBit/issues?state=open&labels=alert&per_page=100"],
            [
              "gh",
              "repos/KvitBit/KvitBit/issues?state=open&labels=dependency-upgrade&per_page=100",
            ],
            ["gh", "repos/KvitBit/KvitBit/issues?state=open&labels=planned&per_page=100"],
            ["gh", "repos/KvitBit/KvitBit/issues?state=open&labels=approval-needed&per_page=100"],
          ]);
          expect(await Bun.file(state).bytes()).toEqual(before);
        }
      } finally {
        db.close();
      }
    }),
  30_000,
);

test(
  "reconciles a lost T3 start acknowledgment without starting another worker",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: [issue(4)], startFailure: true });
      const startFailed = await run(...apply);
      expect(startFailed.status).toBe(1);
      expect(starts(startFailed.calls)).toHaveLength(1);

      await setFixture({ issues: [] });
      const awaiting = await run(...apply);
      expect(awaiting.status).toBe(1);
      expect(starts(awaiting.calls)).toEqual([]);

      const worker = thread(4);
      await setFixture({
        issues: [],
        threads: [
          {
            ...worker,
            messages: [
              ...worker.messages,
              ...Array.from({ length: 100 }, () => ({ role: "assistant", text: "Later message" })),
            ],
          },
        ],
      });
      const recovered = await run(...apply);
      expect(recovered.status).toBe(0);
      expect(recovered.result?.adopted).toEqual([4]);
      expect(writes(recovered.calls)).toEqual([]);

      const next = await run(...apply);
      expect(next.status).toBe(0);
      expect(next.result?.adopted).toEqual([]);
      expect(Arr.some(next.calls, ({ executable }) => executable === "t3")).toBe(false);
    }),
  30_000,
);

test(
  "a concurrent pass reserves the same issue only once",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      await setFixture({ issues: [issue(4)] });
      const passes = await Promise.all([
        run("--apply", "--state", state),
        run("--apply", "--state", state),
      ]);
      expect(Arr.flatMap(passes, ({ calls }) => starts(calls))).toHaveLength(1);
      expect(Arr.flatMap(passes, ({ result }) => result?.started ?? [])).toEqual([4]);
    }),
  30_000,
);

test(
  "keeps a failed GitHub claim visible and retries only while unclaimed",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: [issue(4)], claimFailure: true });
      const lost = await run(...apply);
      expect(lost.status).toBe(1);
      expect(starts(lost.calls)).toEqual([]);

      await setFixture({ issues: [issue(4, claimedLabel)] });
      const unconfirmed = await run(...apply);
      expect(unconfirmed.status).toBe(1);
      expect(unconfirmed.result?.failures).toMatchObject([{ issue: 4, operation: "assignment" }]);
      expect(writes(unconfirmed.calls)).toEqual([]);

      await setFixture({ issues: [issue(4)] });
      const retry = await run(...apply);
      expect(retry.status).toBe(0);
      expect(retry.result?.started).toEqual([4]);
    }),
  30_000,
);

test(
  "an archived worker still makes the assignment ambiguous after Git branch deletion",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      await setFixture({
        issues: [issue(4)],
        threads: [
          thread(4),
          { ...thread(4, "Renamed worker"), threadId: "old-worker-4", archived: true },
        ],
      });
      const pass = await run("--apply", "--state", state);
      expect(pass.status).toBe(1);
      expect(pass.result?.failures).toMatchObject([{ issue: 4, operation: "assignment" }]);
      expect(pass.result?.adopted).toEqual([]);
      expect(writes(pass.calls)).toEqual([]);
    }),
  30_000,
);

test(
  "rejects cross-repository launch and worker adoption",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const repository = { id: 101, full_name: "another/feedback", owner: { id: 1, type: "User" } };
      const github = {
        repository,
        otherRepositories: {
          "repos/KvitBit/KvitBit": {
            id: 100,
            full_name: "KvitBit/KvitBit",
            owner: { id: 1, type: "User" },
          },
        },
        issues: [issue(4)],
        threads: [thread(4)],
      };
      const apply = ["--apply", "--state", state, "--repo", repository.full_name];
      await setFixture(github);
      const wrongProject = await run(...apply);
      expect(wrongProject.status).toBe(1);
      expect(wrongProject.stderr).toContain("The project origin does not match");
      expect(Arr.some(wrongProject.calls, ({ executable }) => executable === "t3")).toBe(false);
      expect(await Bun.file(state).exists()).toBe(false);

      // An old thread can outlive a change to the project's remote.
      await setFixture({ ...github, origin: "ssh://git@ssh.github.com:443/another/feedback.git" });
      const wrongWorker = await run(...apply);
      expect(wrongWorker.status).toBe(1);
      expect(wrongWorker.result?.failures).toMatchObject([
        {
          issue: 4,
          operation: "assignment",
          reason: expect.stringContaining("no matching issue brief"),
        },
      ]);
      expect(wrongWorker.result?.adopted).toEqual([]);
      expect(writes(wrongWorker.calls)).toEqual([]);
    }),
  30_000,
);

test(
  "recognizes the same repository after a GitHub transfer",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      await setFixture({
        repository: { id: 100, full_name: "KvitBit/KvitBit", owner: { id: 1, type: "User" } },
        aliases: ["repos/totalolage/kvitbit"],
        origin: "git@github.com:totalolage/kvitbit.git",
        issues: [issue(4, claimedLabel)],
        threads: [thread(4)],
      });
      const pass = await run("--apply", "--state", state, "--repo", "totalolage/kvitbit");
      expect(pass.status, pass.stderr).toBe(0);
      expect(pass.result).toMatchObject({ repo: "KvitBit/KvitBit", adopted: [4] });
      expect(writes(pass.calls)).toEqual([]);
      expect(
        Arr.some(
          pass.calls,
          ({ executable, args }) =>
            executable === "gh" && args.at(-1) === "repos/totalolage/kvitbit",
        ),
      ).toBe(true);
    }),
  30_000,
);

test(
  "rejects a nested checkout that would resolve to a different T3 workspace root",
  () =>
    withCli(async ({ project, run, setFixture, state }) => {
      const nested = join(project, "nested");
      await Effect.runPromise(fs.makeDirectory(nested));
      await setFixture({
        repository: { id: 101, full_name: "another/feedback", owner: { id: 1, type: "User" } },
        origins: {
          [project]: "https://github.com/KvitBit/KvitBit.git",
          [nested]: "https://github.com/another/feedback.git",
        },
        issues: [issue(4)],
      });
      const pass = await run(
        "--apply",
        "--state",
        state,
        "--project",
        nested,
        "--repo",
        "another/feedback",
      );
      expect(pass.status).toBe(1);
      expect(pass.stderr).toContain("registered T3 workspace root");
      expect(writes(pass.calls)).toEqual([]);
      expect(await Bun.file(state).exists()).toBe(false);
    }),
  30_000,
);

test(
  "a reused GitHub name cannot take over an older worker",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      const worker = thread(4);
      await setFixture({ issues: [issue(4, claimedLabel)], threads: [worker] });
      expect((await run(...apply)).result?.adopted).toEqual([4]);

      const reassignedName = {
        repository: { id: 200, full_name: "KvitBit/KvitBit", owner: { id: 2 } },
        threads: [worker],
        issues: [issue(4, claimedLabel)],
      };
      await setFixture(reassignedName);
      const selection = ["--state", state];
      const dry = await run(...selection);
      expect(dry.result?.plannedAssignments).toEqual([]);
      expect(dry.status).toBe(1);
      const pass = await run("--apply", ...selection);
      expect(pass.status).toBe(1);
      expect(pass.result?.adopted).toEqual([]);
      expect(writes(dry.calls)).toEqual([]);
      expect(writes(pass.calls)).toEqual([]);
      const withoutSavedState = await run();
      expect(withoutSavedState.status).toBe(1);
      expect(withoutSavedState.result?.plannedAssignments).toEqual([]);

      await setFixture({ ...reassignedName, threads: [thread(4, "Legacy worker", null)] });
      const legacy = await run("--apply", ...selection);
      expect(legacy.status).toBe(1);
      expect(legacy.result?.failures[0]?.reason).toContain("conflicting saved assignment");
      expect(writes(legacy.calls)).toEqual([]);
    }),
  30_000,
);

test(
  "a legacy worker requires one matching saved assignment",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      const fixture = {
        issues: [issue(4, claimedLabel)],
        threads: [thread(4, "Legacy worker", null)],
      };
      await setFixture(fixture);
      const unknown = await run(...apply);
      expect(unknown.status).toBe(1);
      expect(unknown.result?.failures[0]?.reason).toContain("no saved repository binding");
      expect(writes(unknown.calls)).toEqual([]);

      const db = new Database(state);
      try {
        const save = db.query("INSERT INTO assignment VALUES (?, ?, 'assigned', ?)");
        save.run(100, 4, "worker-4");
        const known = await run("--state", state);
        expect(known.status).toBe(0);
        expect(known.result?.plannedAssignments).toEqual([]);
        expect(writes(known.calls)).toEqual([]);

        save.run(200, 4, "worker-4");
        const ambiguous = await run(...apply);
        expect(ambiguous.status).toBe(1);
        expect(ambiguous.result?.failures[0]?.reason).toContain("conflicting saved assignment");
        expect(writes(ambiguous.calls)).toEqual([]);
      } finally {
        db.close();
      }
    }),
  30_000,
);

test(
  "checks the initial brief before adopting a discovered worker",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      const worker = thread(4);
      const fixture = { issues: [issue(4, claimedLabel)], threads: [worker] };
      await setFixture({
        ...fixture,
        threads: [
          {
            ...worker,
            messages: [
              ...Arr.map(worker.messages, ({ role, text }) => ({
                role,
                text: Str.replace(
                  "issue-pool-repository-id:100",
                  "issue-pool-repository-id:101",
                )(text),
              })),
              ...worker.messages,
            ],
          },
        ],
      });
      const pass = await run(...apply);
      expect(pass.status).toBe(1);
      expect(pass.result?.failures).toMatchObject([
        {
          issue: 4,
          operation: "assignment",
          reason: expect.stringContaining("no matching issue brief"),
        },
      ]);
      expect(pass.result?.adopted).toEqual([]);
      expect(writes(pass.calls)).toEqual([]);
    }),
  30_000,
);

test(
  "a local worker branch without a T3 record blocks launch",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      await setFixture({ issues: [issue(4)], branches: [thread(4).branch] });
      const pass = await run("--apply", "--state", state);
      expect(pass.status).toBe(1);
      expect(pass.result?.failures[0]?.reason).toContain("without a matching T3 thread");
      expect(writes(pass.calls)).toEqual([]);
    }),
  30_000,
);

test(
  "picks up dependency upgrades and prioritizes security issues",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      await setFixture({
        issues: [
          { number: 12, state: "open", labels: [{ name: "alert" }], assignees: [] },
          issue(13),
          {
            number: 14,
            state: "open",
            labels: [{ name: "dependency-upgrade" }, { name: "dependency-security" }],
            assignees: [],
          },
        ],
      });
      const pass = await run("--apply", "--state", state, "--max-workers", "3");
      expect(pass.status, pass.stderr).toBe(0);
      expect(pass.result?.plannedAssignments).toEqual([14, 12, 13]);
      expect(pass.result?.started).toEqual([14, 12, 13]);
      expect(pass.result?.failures).toEqual([]);
    }),
  30_000,
);

test(
  "an idle apply pass never invokes T3 or fetches",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      await setFixture({ issues: [] });
      const pass = await run("--apply", "--state", state);
      expect(pass.status, pass.stderr).toBe(0);
      expect(pass.result?.plannedAssignments).toEqual([]);
      expect(Arr.map(pass.calls, ({ executable }) => executable)).toEqual([
        "gh",
        "git",
        "gh",
        "gh",
        "gh",
        "gh",
        "gh",
      ]);
      expect(writes(pass.calls)).toEqual([]);
    }),
  30_000,
);

test(
  "reports configuration, GitHub, fetch and claim failures without starting a worker",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const missingState = await run("--apply");
      expect(missingState.status).toBe(1);
      expect(missingState.stderr).toContain("--apply requires --state");
      expect(missingState.calls).toEqual([]);
      const invalidCap = await run("--max-workers", "0");
      expect(invalidCap.status).toBe(1);
      expect(invalidCap.calls).toEqual([]);

      for (const failure of ["githubFailure", "fetchFailure", "claimFailure"]) {
        await setFixture({ issues: [issue(4)], [failure]: true });
        const pass = await run("--apply", "--state", state);
        expect(pass.status).toBe(1);
        expect(starts(pass.calls)).toEqual([]);
      }

      const repository = { id: 101, full_name: "another/feedback", owner: { id: 1, type: "User" } };
      await setFixture({
        issues: [issue(4)],
        repository,
        origin: "https://github.com/another/feedback.git",
      });
      const successful = await run("--apply", "--state", state, "--repo", repository.full_name);
      expect(successful.status).toBe(0);
      expect(successful.result?.started).toEqual([4]);
      expect(starts(successful.calls)[0]?.input).toContain(
        "https://github.com/another/feedback/issues/4",
      );
    }),
  30_000,
);

test(
  "approval briefs park independently of implementation",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      const planned = { ...issue(4), labels: [{ name: "planned" }] };
      const approval = { ...planned, labels: [{ name: "approval-needed" }] };
      await setFixture({ issues: [approval] });
      const brief = await run(...apply);
      expect(brief.result?.started).toEqual([4]);
      expect(starts(brief.calls)[0]?.args).toContain("issue-pool/approval-4-10004");
      expect(starts(brief.calls)[0]?.input).toContain(
        "Do not edit code, open a PR, run a migration",
      );
      expect(starts(brief.calls)[0]?.input).toContain("awaiting-approval");
      expect(starts(brief.calls)[0]?.input).toContain("role-council");
      expect(starts(brief.calls)[0]?.input).toContain("start kvitbit-issue-pool.service");
      expect((await run(...apply)).result?.started).toEqual([]);

      await setFixture({
        issues: [{ ...planned, labels: [...planned.labels, { name: "awaiting-approval" }] }],
      });
      expect((await run(...apply)).result?.started).toEqual([]);

      await setFixture({ issues: [approval], approvalEvent: 10005 });
      const anotherBrief = await run(...apply);
      expect(anotherBrief.result?.started).toEqual([4]);
      expect(starts(anotherBrief.calls)[0]?.args).toContain("issue-pool/approval-4-10005");

      const beforeRelease = {
        issues: [approval],
        approvalEvent: 10005,
        finishedApproval: {
          event: 10005,
          councilRole: "council",
          councilMembers: 2,
          verdict: "ISSUE_POOL_COUNCIL_CONSENSUS 100/4/10005\nUse the existing design.",
        },
      };
      for (const invalid of [
        { latestRunStatus: "failed" },
        { result: "Different Council output" },
      ]) {
        await setFixture({
          ...beforeRelease,
          threads: [
            { ...thread(4), threadId: "brief-10005", branch: "issue-pool/approval-4-10005" },
          ],
          finishedApproval: { ...beforeRelease.finishedApproval, ...invalid },
        });
        const rejectedVerdict = await run(...apply);
        expect(rejectedVerdict.status, rejectedVerdict.stderr).toBe(0);
        expect(
          Arr.some(rejectedVerdict.calls, ({ args }) => args.at(-1) === "labels[]=planned"),
        ).toBe(false);
      }
      await setFixture({ ...beforeRelease, commentFailure: true });
      const missingComment = await run(...apply);
      expect(missingComment.status).toBe(1);
      expect(
        Arr.some(missingComment.calls, ({ args }) =>
          Str.includes("issue-pool-council")(args.at(-1) ?? ""),
        ),
      ).toBe(true);
      expect(Arr.some(missingComment.calls, ({ args }) => args.at(-1) === "labels[]=planned")).toBe(
        false,
      );
      await setFixture(beforeRelease);
      const released = await run(...apply);
      expect(released.status, released.stderr).toBe(0);
      expect(
        Arr.some(released.calls, ({ args }) =>
          Str.includes('"taskId":"council-task"')(args.at(-1) ?? ""),
        ),
      ).toBe(true);
      expect(
        Arr.some(
          released.calls,
          ({ args }) => args[4] === "DELETE" && Str.endsWith("/approval-needed")(args[5] ?? ""),
        ),
      ).toBe(true);

      await setFixture({ issues: [planned], approvalEvent: 10005 });
      const implementation = await run(...apply);
      expect(implementation.result?.started).toEqual([4]);
      expect(starts(implementation.calls)[0]?.args).toContain("issue-pool/issue-4");
    }),
  30_000,
);

test(
  "admission counts earlier workers and defers issues until capacity returns",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state, "--max-workers", "1"];
      const issues = [issue(4), issue(5)];
      await setFixture({ issues, activeWorkers: ["earlier-worker"] });
      const capped = await run(...apply);
      expect(capped.result?.started).toEqual([]);
      expect(capped.stderr).toContain('"blocked":["worker limit"]');
      expect(starts(capped.calls)).toHaveLength(0);

      await setFixture({ issues, activeCouncil: true });
      const councilCapped = await run(...apply);
      expect(councilCapped.result?.started).toEqual([]);
      expect(councilCapped.stderr).toContain('"active":1');
      expect(councilCapped.stderr).toContain('"blocked":["worker limit"]');

      await setFixture({ issues });
      const diskBlocked = await run(...apply, "--min-disk-mib", "9007199254740991");
      expect(diskBlocked.stderr).toContain('"blocked":["disk"]');
      expect(starts(diskBlocked.calls)).toHaveLength(0);

      const uncapped = await run(...apply);
      expect(uncapped.result?.started).toEqual([4]);
      expect(uncapped.stderr).toContain('"blocked":["worker limit"]');
    }),
  30_000,
);

test(
  "rejects a worker verdict and retries a finished approval only twice",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      const approval = issue(4, "approval-needed");
      await setFixture({ issues: [approval] });
      expect((await run(...apply)).result?.started).toEqual([4]);

      await setFixture({ issues: [issue(4, "planned")] });
      const bypass = await run(...apply);
      expect(bypass.status).toBe(1);
      expect(starts(bypass.calls)).toEqual([]);

      await setFixture({
        issues: [approval],
        threads: [{ ...thread(4), threadId: "brief-10004", branch: "issue-pool/approval-4-10004" }],
        finishedApproval: {
          event: 10004,
          councilRole: "council",
          councilMembers: 1,
          verdict: "ISSUE_POOL_COUNCIL_CONSENSUS 100/4/10004\nUnverified choice.",
        },
      });
      for (const attempt of [1, 2]) {
        const retried = await run(...apply);
        expect(retried.status, `retry ${attempt}`).toBe(0);
        expect(
          Arr.filter(
            retried.calls,
            ({ executable, args }) => executable === "t3" && args[1] === "send",
          ),
        ).toHaveLength(1);
      }
      await setFixture({
        issues: [approval],
        parkFailure: true,
        threads: [{ ...thread(4), threadId: "brief-10004", branch: "issue-pool/approval-4-10004" }],
        finishedApproval: { event: 10004 },
      });
      const parked = await run(...apply);
      expect(parked.status).toBe(1);
      expect(
        Arr.some(parked.calls, ({ args }) => args.at(-1) === "labels[]=awaiting-approval"),
      ).toBe(true);
      const reconciled = await run(...apply);
      expect(reconciled.status, reconciled.stderr).toBe(0);
      expect(Arr.some(reconciled.calls, ({ args }) => args[1] === "send")).toBe(false);
      await setFixture({ issues: [issue(4, "planned")] });
      const parkedBypass = await run(...apply);
      expect(parkedBypass.status).toBe(1);
      expect(starts(parkedBypass.calls)).toEqual([]);
      expect((await run(...apply, "--authorize-approval", "10004")).status).toBe(0);
      expect((await run(...apply)).result?.started).toEqual([4]);
    }),
  30_000,
);

const humanApproval = {
  issues: [issue(4, "approval-needed")],
  finishedApproval: { event: 10004 },
  threads: [
    {
      ...thread(4),
      threadId: "brief-10004",
      branch: "issue-pool/approval-4-10004",
      messages: [{ role: "assistant", text: "ISSUE_POOL_HUMAN_APPROVAL 100/4/10004" }],
    },
  ],
};

test(
  "removes a parking label applied to a replacement approval",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: humanApproval.issues });
      expect((await run(...apply)).result?.started).toEqual([4]);
      await setFixture({ ...humanApproval, replaceApprovalOnPark: true });
      const replaced = await run(...apply);
      expect(replaced.status, replaced.stderr).toBe(0);
      expect(
        Arr.some(
          replaced.calls,
          ({ args }) => args[4] === "DELETE" && Str.endsWith("/awaiting-approval")(args[5] ?? ""),
        ),
      ).toBe(true);
      const next = await run(...apply);
      expect(starts(next.calls)[0]?.args).toContain("issue-pool/approval-4-10005");
    }),
  30_000,
);

test(
  "retries parking when a closed approval reopens",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: humanApproval.issues });
      expect((await run(...apply)).result?.started).toEqual([4]);
      await setFixture({ ...humanApproval, closeOnShow: true });
      const closed = await run(...apply);
      expect(closed.status, closed.stderr).toBe(0);
      expect(
        Arr.some(closed.calls, ({ args }) => args.at(-1) === "labels[]=awaiting-approval"),
      ).toBe(false);
      expect((await run(...apply, "--authorize-approval", "10004")).status).toBe(1);

      await setFixture({ issues: humanApproval.issues });
      const reopened = await run(...apply);
      expect(reopened.status, reopened.stderr).toBe(0);
      expect(
        Arr.some(reopened.calls, ({ args }) => args.at(-1) === "labels[]=awaiting-approval"),
      ).toBe(true);
      expect((await run(...apply, "--authorize-approval", "10004")).status).toBe(0);
    }),
  30_000,
);

test(
  "preserves a replacement's own parking label when the old request never wrote one",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: humanApproval.issues });
      expect((await run(...apply)).result?.started).toEqual([4]);
      await setFixture({ ...humanApproval, closeOnShow: true });
      expect((await run(...apply)).status).toBe(0);
      await setFixture({
        approvalEvent: 10005,
        issues: [issue(4, "approval-needed", "awaiting-approval")],
      });
      const pass = await run(...apply);
      expect(pass.status, pass.stderr).toBe(0);
      expect(Arr.some(pass.calls, ({ args }) => args[4] === "DELETE")).toBe(false);
      expect(starts((await run(...apply)).calls)).toEqual([]);
    }),
  30_000,
);

test(
  "allows operator authorization of a legacy parked approval",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: humanApproval.issues });
      expect((await run(...apply)).result?.started).toEqual([4]);
      await setFixture({ issues: [issue(4, "approval-needed", "awaiting-approval")] });
      expect((await run(...apply)).result?.started).toEqual([]);
      await setFixture({ issues: [issue(4, "planned")] });
      expect((await run(...apply)).status).toBe(1);
      expect((await run(...apply, "--authorize-approval", "10004")).status).toBe(0);
      expect((await run(...apply)).result?.started).toEqual([4]);
    }),
  30_000,
);

test(
  "releases a parked approval only after Filip replies in the brief thread",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: humanApproval.issues });
      expect((await run(...apply)).result?.started).toEqual([4]);
      await setFixture(humanApproval);
      expect((await run(...apply)).status).toBe(0);

      const brief = {
        threadId: "brief-10004",
        role: "assistant",
        text: "Brief\nISSUE_POOL_HUMAN_APPROVAL 100/4/10004",
      };
      const approved = {
        threadId: "brief-10004",
        role: "assistant",
        text: "ISSUE_POOL_HUMAN_APPROVED 100/4/10004\nShip it owner-only.",
      };
      const parked = {
        issues: [issue(4, "approval-needed", "awaiting-approval")],
        finishedApproval: { event: 10004 },
      };
      await setFixture({
        ...parked,
        registryMessages: [
          brief,
          { threadId: "brief-10004", role: "user", text: "retry", createdBy: "agent" },
          approved,
        ],
      });
      const unanswered = await run(...apply);
      expect(unanswered.status, unanswered.stderr).toBe(0);
      expect(writes(unanswered.calls)).toEqual([]);

      await setFixture({
        ...parked,
        registryMessages: [
          brief,
          { threadId: "brief-10004", role: "user", text: "Approved.", createdBy: "user" },
          approved,
        ],
      });
      const released = await run(...apply);
      expect(released.status, released.stderr).toBe(0);
      const comment = Arr.findFirst(released.calls, ({ args }) =>
        Str.endsWith("/comments")(args[5] ?? ""),
      );
      expect(comment._tag === "Some" && comment.value.args.at(-1)).toContain("Ship it owner-only.");
      const deleted = Arr.filter(released.calls, ({ args }) => args[4] === "DELETE");
      expect(Arr.map(deleted, ({ args }) => Str.split(args[5] ?? "", "/").at(-1))).toEqual([
        "approval-needed",
        "awaiting-approval",
      ]);
      expect(Arr.some(released.calls, ({ args }) => args.at(-1) === "labels[]=planned")).toBe(true);

      await setFixture({ issues: [issue(4, "planned", "awaiting-approval")] });
      const resumed = await run(...apply);
      expect(resumed.status, resumed.stderr).toBe(0);
      expect(Arr.some(resumed.calls, ({ args }) => args[4] === "DELETE")).toBe(true);
      await setFixture({ issues: [issue(4, "planned")] });
      expect((await run(...apply)).result?.started).toEqual([4]);
    }),
  30_000,
);

test(
  "tracks a capacity-deferred approval before it can dispatch",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state, "--max-workers", "1"];
      await setFixture({ issues: [issue(4, "approval-needed")], activeWorkers: ["busy"] });
      expect((await run(...apply)).result?.started).toEqual([]);
      await setFixture({ issues: [issue(4, "planned")] });
      const pass = await run(...apply);
      expect(pass.status).toBe(1);
      expect(pass.result?.started).toEqual([]);
      expect((await run(...apply, "--authorize-approval", "10004")).status).toBe(1);
    }),
  30_000,
);

test(
  "reports orphaned launches and reclaims capacity without another start for that slot",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state, "--max-workers", "1"];
      await setFixture({ issues: [issue(4)], startFailure: true });
      expect((await run(...apply)).status).toBe(1);
      await setFixture({ issues: [issue(4, claimedLabel), issue(5)] });
      const observed = await run(...apply);
      expect(observed.result?.orphanedLaunches).toEqual([
        { issue: 4, slot: 4, capacityReclaimed: false, branchExists: false },
      ]);
      expect(starts(observed.calls)).toEqual([]);

      const db = new Database(state);
      db.run("UPDATE launch_orphan SET observed_at = 0");
      db.close();
      await setFixture({ issues: [issue(4, claimedLabel), issue(5)], noticeFailure: true });
      const missingNotice = await run(...apply);
      expect(missingNotice.status).toBe(1);
      expect(missingNotice.result?.started).toEqual([]);

      await setFixture({
        issues: [issue(4, claimedLabel), issue(5)],
        branches: ["issue-pool/issue-4"],
      });
      const ambiguous = await run(...apply);
      expect(ambiguous.result?.orphanedLaunches).toEqual([
        { issue: 4, slot: 4, capacityReclaimed: false, branchExists: true },
      ]);
      await setFixture({ issues: [issue(4, claimedLabel), issue(5)] });
      const reclaimed = await run(...apply);
      expect(reclaimed.result?.orphanedLaunches).toEqual([
        { issue: 4, slot: 4, capacityReclaimed: true, branchExists: false },
      ]);
      expect(reclaimed.result?.started).toEqual([5]);
      expect(Arr.some(ambiguous.calls, ({ args }) => args[3] === "Issue pool notice #4")).toBe(
        true,
      );
      expect(
        Arr.some((await run(...apply)).calls, ({ args }) => args[3] === "Issue pool notice #4"),
      ).toBe(false);
    }),
  30_000,
);

test("approval routing consults Council only for agent decisions and parks on fallback", () => {
  const launchCouncil = (verdict: "resolved" | "needs-human" | "inconclusive") => {
    expect(approvalAction(["agent-decision"])).toBe("consult-council");
    return verdict;
  };
  expect(approvalAction(["human-required"])).toBe("park-for-human");
  expect(approvalAction(["agent-decision", launchCouncil("resolved")])).toBe("release-to-planned");
  expect(approvalAction(["agent-decision", launchCouncil("needs-human")])).toBe("park-for-human");
  expect(approvalAction(["agent-decision", launchCouncil("inconclusive")])).toBe("park-for-human");
});

test(
  "a claim racing with approval labels releases the claim and preserves resumption",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: [issue(4)], claimApprovalRace: true });
      const raced = await run(...apply);
      expect(raced.result?.started).toEqual([]);
      expect(Arr.some(raced.calls, ({ args }) => args.includes("DELETE"))).toBe(true);
      await setFixture({ issues: [issue(4)] });
      expect((await run(...apply)).result?.started).toEqual([4]);
    }),
  30_000,
);

test(
  "adopts a missing approval acknowledgment without trusting a premature label release",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state, "--max-workers", "1"];
      const approval = issue(4, "approval-needed");
      await setFixture({ issues: [approval], startFailure: true });
      const rejected = await run(...apply);
      expect(rejected.status).toBe(1);
      const initialBrief = starts(rejected.calls)[0]?.input ?? "";
      expect(initialBrief).toContain("<!-- issue-pool-approval-brief -->");

      const worker = {
        ...thread(4),
        threadId: "brief-10004",
        branch: "issue-pool/approval-4-10004",
        messages: [{ role: "user", text: initialBrief }],
      };
      await setFixture({ issues: [issue(4, "planned")], threads: [worker] });
      const pass = await run(...apply);
      expect(pass.status).toBe(1);
      expect(pass.result?.adopted).toEqual([4]);
      expect(pass.result?.started).toEqual([]);
      expect(starts(pass.calls)).toEqual([]);
    }),
  30_000,
);

test(
  "retries persisted claim cleanup before dispatching approval",
  () =>
    withCli(async ({ run, setFixture, state }) => {
      const apply = ["--apply", "--state", state];
      await setFixture({ issues: [issue(4)], claimApprovalRace: true, claimCleanupFailure: true });
      const first = await run(...apply);
      expect(first.status).toBe(1);
      expect(first.result?.started).toEqual([]);

      const db = new Database(state, { readonly: true });
      try {
        expect(db.query("SELECT issue FROM claim_cleanup").all()).toEqual([{ issue: 4 }]);
        await setFixture({ issues: [issue(4, "approval-needed", claimedLabel)] });
        const resumed = await run(...apply);
        expect(resumed.status, resumed.stderr).toBe(0);
        expect(Arr.some(resumed.calls, ({ args }) => args.includes("DELETE"))).toBe(true);
        expect(resumed.result?.started).toEqual([4]);
        expect(db.query("SELECT issue FROM claim_cleanup").all()).toEqual([]);
        expect(db.query("SELECT issue FROM assignment WHERE issue = 4").all()).toEqual([]);
        const next = await run(...apply);
        expect(next.result?.started).toEqual([]);
        expect(Arr.some(next.calls, ({ args }) => args.includes("DELETE"))).toBe(false);
      } finally {
        db.close();
      }
    }),
  30_000,
);
