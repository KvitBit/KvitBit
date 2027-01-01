/**
 * Publishes the `Kvitbit Contraction Soak` commit status on a PR head: pending until every
 * schema contraction prerequisite in the PR has served in production for 24 hours.
 *
 *   bun scripts/check-contraction-soak.ts --pr <number>
 *   bun scripts/check-contraction-soak.ts --sweep
 *   bun scripts/check-contraction-soak.ts --check-ledger
 *
 * `--check-ledger` reads and decodes the ledger, prints what the soak check would see, and
 * publishes nothing; it needs no GitHub token.
 *
 * Reads production promotion history directly from the authoritative GCS release ledger
 * (`gs://<KVITBIT_ALCHEMY_STATE_BUCKET>/<KVITBIT_RELEASE_LEDGER_OBJECT:-release/prod.json>`),
 * replacing GitHub Deployments operational scraping.
 */
import { parseArgs } from "node:util";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import {
  type LedgerState,
  makeGcsLedger,
  ReleaseError,
  type ReleaseManifest,
} from "@kvitbit/alchemy/release/ledger";
import { contractionSourceRefs, migrationRoot } from "@kvitbit/alchemy/release/migration-contracts";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { runCommand } from "./check-migration-compat";

export class SoakError extends Schema.TaggedError<SoakError, { readonly brand: unique symbol }>()(
  "SoakError",
  { message: Schema.String },
) {}

export const statusContext = "Kvitbit Contraction Soak";
export const soakingLabel = "contraction:soaking";
const soakMillis = 24 * 60 * 60 * 1000;
const descriptionLimit = 140;
const migrationPath = /^packages\/db\/drizzle\/[^/]+\/migration\.sql$/;
const usage =
  "Usage: bun scripts/check-contraction-soak.ts (--pr <number> | --sweep | --check-ledger)";

const fail = (message: string) => Effect.fail(SoakError.make({ message }));

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface GitHubRequest {
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: unknown;
}

export interface GitHubResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface SoakPorts {
  readonly git: (args: readonly string[]) => Effect.Effect<CommandResult, SoakError>;
  readonly github: (request: GitHubRequest) => Effect.Effect<GitHubResponse, SoakError>;
  readonly readLedger: Effect.Effect<LedgerState | undefined, SoakError>;
}

export interface RunContext {
  readonly repository: string;
  readonly targetUrl: string | undefined;
}

const PullRequest = Schema.Struct({
  number: Schema.Finite,
  state: Schema.String,
  base: Schema.Struct({ sha: Schema.String, ref: Schema.String }),
  head: Schema.Struct({
    sha: Schema.String,
    repo: Schema.NullOr(Schema.Struct({ full_name: Schema.String })),
  }),
  labels: Schema.Array(Schema.Struct({ name: Schema.String })),
});
export type PullRequest = typeof PullRequest.Type;

const LabeledIssue = Schema.Struct({
  number: Schema.Finite,
  pull_request: Schema.optional(Schema.Unknown),
});

export interface Promotion {
  readonly releaseId: string;
  readonly sha: string;
  readonly promotedAt: number;
}

export type Prerequisite =
  | { readonly kind: "unresolved"; readonly ref: string }
  | { readonly kind: "unpromoted"; readonly ref: string; readonly sha: string }
  | {
      readonly kind: "promoted";
      readonly ref: string;
      readonly sha: string;
      readonly promotedAt: number;
    };

export interface Decision {
  readonly state: "success" | "pending" | "failure";
  readonly description: string;
  readonly soaking: boolean;
}

export type Mode = { readonly kind: "pr"; readonly number: number } | { readonly kind: "sweep" };
export type Command = Mode | { readonly kind: "check-ledger" };

export const migrationPaths = (diff: string) =>
  Arr.filter(Str.split(diff, "\0"), (path) => migrationPath.test(path));

export const formatInstant = (millis: number) =>
  `${DateTime.makeUnsafe(millis).pipe(DateTime.formatIso, Str.slice(0, 16))}Z`;

export const truncate = (text: string) =>
  text.length <= descriptionLimit ? text : `${Str.slice(text, 0, descriptionLimit - 1)}…`;

const short = (sha: string) => Str.slice(sha, 0, 7);

const soaked = (prerequisite: Prerequisite, now: number) =>
  prerequisite.kind === "promoted" && now - prerequisite.promotedAt >= soakMillis;

const waitingFor = (prerequisite: Prerequisite) =>
  prerequisite.kind === "promoted"
    ? `Waiting for 24h soak of ${short(prerequisite.sha)} (eligible ${formatInstant(prerequisite.promotedAt + soakMillis)})`
    : `Waiting for production deploy of ${short(prerequisite.kind === "unpromoted" ? prerequisite.sha : prerequisite.ref)}`;

const elapsedFor = (prerequisite: Prerequisite) =>
  prerequisite.kind === "promoted"
    ? `${short(prerequisite.sha)} (since ${formatInstant(prerequisite.promotedAt)})`
    : prerequisite.ref;

export const decide = ({
  prerequisites,
  now,
}: {
  readonly prerequisites: readonly Prerequisite[];
  readonly now: number;
}): Decision => {
  if (prerequisites.length === 0) {
    return { state: "success", description: "No schema contractions", soaking: false };
  }
  const unresolved = Arr.filter(
    prerequisites,
    (prerequisite) => prerequisite.kind === "unresolved",
  );
  if (unresolved.length > 0) {
    const refs = Arr.join(
      Arr.map(unresolved, (prerequisite) => prerequisite.ref),
      ", ",
    );
    return {
      state: "failure",
      description: truncate(`Unknown contraction prerequisite ${refs}`),
      soaking: false,
    };
  }
  const waiting = Arr.filter(prerequisites, (prerequisite) => !soaked(prerequisite, now));
  if (waiting.length > 0) {
    return {
      state: "pending",
      description: truncate(Arr.join(Arr.map(waiting, waitingFor), "; ")),
      soaking: true,
    };
  }
  return {
    state: "success",
    description: truncate(`Soak elapsed for ${Arr.join(Arr.map(prerequisites, elapsedFor), ", ")}`),
    soaking: false,
  };
};

/**
 * Extracts newest-first production promotions recorded in the authoritative GCS release ledger.
 * Only steady-state (`phase === "idle"`) ledgers contribute serving releases; rollbacks clear
 * `promotedAt` entries on invalidated releases so their soak restarts cleanly.
 */
export const promotionsFromLedger = (
  ledger: LedgerState | undefined,
): ReadonlyArray<{
  readonly manifest: ReleaseManifest;
  readonly promotedAt: number | undefined;
}> => {
  if (ledger === undefined || ledger.phase !== "idle") return [];
  const entries = [ledger.lkgManifest, ...ledger.history];
  return Arr.map(entries, (manifest) => ({
    manifest,
    promotedAt: ledger.promotedAt?.[manifest.releaseId],
  }));
};

export const parseMode = (args: readonly string[]) =>
  Effect.try({
    try: () =>
      parseArgs({
        args: [...args],
        options: {
          pr: { type: "string" },
          sweep: { type: "boolean" },
          "check-ledger": { type: "boolean" },
        },
      }).values,
    catch: (error) => SoakError.make({ message: `${String(error)}\n${usage}` }),
  }).pipe(
    Effect.flatMap((values): Effect.Effect<Command, SoakError> => {
      const selected = [
        values.pr !== undefined,
        values.sweep === true,
        values["check-ledger"] === true,
      ];
      if (Arr.filter(selected, Boolean).length !== 1) return fail(usage);
      if (values.sweep === true) return Effect.succeed({ kind: "sweep" });
      if (values["check-ledger"] === true) return Effect.succeed({ kind: "check-ledger" });
      const number = Number(values.pr);
      return Number.isSafeInteger(number) && number > 0
        ? Effect.succeed({ kind: "pr", number })
        : fail(usage);
    }),
  );

export const runUrl = ({
  server,
  repository,
  runId,
}: {
  readonly server: string;
  readonly repository: string;
  readonly runId: Option.Option<string>;
}) =>
  runId.pipe(
    Option.map((id) => `${server}/${repository}/actions/runs/${id}`),
    Option.getOrUndefined,
  );

const gitOutput = Effect.fn("ContractionSoak.gitOutput")(function* (
  ports: SoakPorts,
  args: readonly string[],
) {
  const result = yield* ports.git(args);
  if (result.exitCode !== 0) {
    return yield* fail(`git ${args[0]} failed: ${Str.trim(result.stderr)}`);
  }
  return result.stdout;
});

const expectStatus = (response: GitHubResponse, request: GitHubRequest, accepted: number[]) =>
  Arr.contains(accepted, response.status)
    ? Effect.succeed(response)
    : fail(`GitHub ${request.method} ${request.path} returned ${response.status}`);

const githubJson = Effect.fn("ContractionSoak.githubJson")(function* <S extends Schema.Top>(
  ports: SoakPorts,
  path: string,
  schema: S & Schema.Decoder<unknown>,
) {
  const request: GitHubRequest = { method: "GET", path };
  const response = yield* Effect.flatMap(ports.github(request), (result) =>
    expectStatus(result, request, [200]),
  );
  return yield* Schema.decodeUnknownEffect(schema)(response.body).pipe(
    Effect.mapError((error) =>
      SoakError.make({ message: `Unexpected GitHub response for ${path}: ${error.message}` }),
    ),
  );
});

const isAncestor = Effect.fn("ContractionSoak.isAncestor")(function* (
  ports: SoakPorts,
  ancestor: string,
  descendant: string,
) {
  if (ancestor === descendant) return true;
  // Exit 1 means not an ancestor; 128 means an unknown commit, which cannot contain it either.
  const result = yield* ports.git(["merge-base", "--is-ancestor", ancestor, descendant]);
  return result.exitCode === 0;
});

export interface ProductionHistory {
  readonly ledger: Effect.Effect<LedgerState | undefined, SoakError>;
}

export const makeProductionHistory = Effect.fn("ContractionSoak.history")(function* (
  ports: SoakPorts,
) {
  const ledger = yield* Effect.cached(ports.readLedger);
  return { ledger } satisfies ProductionHistory;
});

// Walks GCS ledger promotions newest first. The soak starts at the oldest promotion of the
// unbroken serving run containing the prerequisite: a rollback below it or stripped `promotedAt`
// restarts the soak window.
const servingSince = Effect.fn("ContractionSoak.servingSince")(function* (
  ports: SoakPorts,
  history: ProductionHistory,
  prerequisite: string,
  now: number,
) {
  const ledger = yield* history.ledger;
  const entries = promotionsFromLedger(ledger);
  let since: number | undefined;
  for (const entry of entries) {
    const sha = entry.manifest.sourceSha;
    if (sha === undefined || entry.promotedAt === undefined) break;
    if (!(yield* isAncestor(ports, prerequisite, sha))) break;
    since = entry.promotedAt;
    if (now - since >= soakMillis) break;
  }
  return since;
});

interface ResolvedRef {
  readonly ref: string;
  readonly sha: string | undefined;
}

const resolveRef = Effect.fn("ContractionSoak.resolveRef")(function* (
  ports: SoakPorts,
  ref: string,
) {
  const resolved = yield* ports.git([
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  const sha = resolved.exitCode === 0 ? Str.trim(resolved.stdout) : undefined;
  return { ref, sha } satisfies ResolvedRef;
});

const classify = Effect.fn("ContractionSoak.classify")(function* (
  ports: SoakPorts,
  history: ProductionHistory,
  { ref, sha }: ResolvedRef,
  now: number,
) {
  if (sha === undefined) return { kind: "unresolved", ref } satisfies Prerequisite;
  const promotedAt = yield* servingSince(ports, history, sha, now);
  return promotedAt === undefined
    ? ({ kind: "unpromoted", ref, sha } satisfies Prerequisite)
    : ({ kind: "promoted", ref, sha, promotedAt } satisfies Prerequisite);
});

const contractionRefs = Effect.fn("ContractionSoak.contractionRefs")(function* (
  ports: SoakPorts,
  pr: PullRequest,
) {
  // Base and head may postdate the checkout; fetch both before diffing.
  yield* gitOutput(ports, [
    "fetch",
    "--no-tags",
    "--quiet",
    "origin",
    `refs/heads/${pr.base.ref}`,
    `refs/pull/${pr.number}/head`,
  ]);
  const diff = yield* gitOutput(ports, [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=AM",
    "-z",
    `${pr.base.sha}...${pr.head.sha}`,
    "--",
    migrationRoot,
  ]);
  const refs = new Set<string>();
  for (const path of migrationPaths(diff)) {
    const sql = yield* gitOutput(ports, ["show", `${pr.head.sha}:${path}`]);
    for (const ref of contractionSourceRefs(sql)) refs.add(ref);
  }
  return [...refs];
});

const addLabel = Effect.fn("ContractionSoak.addLabel")(function* (
  ports: SoakPorts,
  repository: string,
  pr: PullRequest,
) {
  const add: GitHubRequest = {
    method: "POST",
    path: `repos/${repository}/issues/${pr.number}/labels`,
    body: { labels: [soakingLabel] },
  };
  const added = yield* ports.github(add);
  if (added.status !== 404 && added.status !== 422) {
    return yield* expectStatus(added, add, [200]);
  }
  const create: GitHubRequest = {
    method: "POST",
    path: `repos/${repository}/labels`,
    body: {
      name: soakingLabel,
      color: "fbca04",
      description: "Schema contraction waiting for its 24h production soak",
    },
  };
  // 422 here means another run created the label first.
  yield* Effect.flatMap(ports.github(create), (result) => expectStatus(result, create, [201, 422]));
  return yield* Effect.flatMap(ports.github(add), (result) => expectStatus(result, add, [200]));
});

const removeLabel = (ports: SoakPorts, repository: string, pr: PullRequest) => {
  const request: GitHubRequest = {
    method: "DELETE",
    path: `repos/${repository}/issues/${pr.number}/labels/${encodeURIComponent(soakingLabel)}`,
  };
  return Effect.flatMap(ports.github(request), (result) =>
    expectStatus(result, request, [200, 404]),
  );
};

const CombinedStatus = Schema.Struct({
  statuses: Schema.Array(
    Schema.Struct({
      context: Schema.String,
      state: Schema.String,
      description: Schema.String.pipe(Schema.NullOr, Schema.optional),
    }),
  ),
});

// GitHub caps statuses per SHA and context, and the sweep re-evaluates every 15 minutes.
const statusUnchanged = Effect.fn("ContractionSoak.statusUnchanged")(function* (
  ports: SoakPorts,
  repository: string,
  sha: string,
  decision: Decision,
) {
  const combined = yield* githubJson(
    ports,
    `repos/${repository}/commits/${sha}/status?per_page=100`,
    CombinedStatus,
  );
  return Arr.some(
    combined.statuses,
    (status) =>
      status.context === statusContext &&
      status.state === decision.state &&
      status.description === decision.description,
  );
});

const publish = Effect.fn("ContractionSoak.publish")(function* (
  ports: SoakPorts,
  context: RunContext,
  pr: PullRequest,
  decision: Decision,
) {
  const request: GitHubRequest = {
    method: "POST",
    path: `repos/${context.repository}/statuses/${pr.head.sha}`,
    body: {
      state: decision.state,
      context: statusContext,
      description: decision.description,
      target_url: context.targetUrl ?? null,
    },
  };
  if (!(yield* statusUnchanged(ports, context.repository, pr.head.sha, decision))) {
    yield* Effect.flatMap(ports.github(request), (result) => expectStatus(result, request, [201]));
  }
  const labeled = Arr.some(pr.labels, (label) => label.name === soakingLabel);
  if (decision.soaking && !labeled) yield* addLabel(ports, context.repository, pr);
  if (!decision.soaking && labeled) yield* removeLabel(ports, context.repository, pr);
});

export const evaluatePullRequest = Effect.fn("ContractionSoak.evaluatePullRequest")(function* (
  ports: SoakPorts,
  context: RunContext,
  history: ProductionHistory,
  pr: PullRequest,
) {
  if (pr.state !== "open" || pr.head.repo?.full_name !== context.repository) {
    yield* Console.log(`PR #${pr.number} is closed or from a fork; skipping`);
    return;
  }
  const refs = yield* contractionRefs(ports, pr);
  const resolved = yield* Effect.forEach(refs, (ref) => resolveRef(ports, ref), {
    concurrency: 1,
  });
  // Different abbreviations of one commit are one prerequisite.
  const unique = Arr.dedupeWith(resolved, (a, b) => a.sha !== undefined && a.sha === b.sha);
  const now = yield* Clock.currentTimeMillis;
  const prerequisites = yield* Effect.forEach(unique, (ref) => classify(ports, history, ref, now), {
    concurrency: 1,
  });
  const decision = decide({ prerequisites, now });
  yield* publish(ports, context, pr, decision);
  yield* Console.log(`PR #${pr.number}: ${decision.state}: ${decision.description}`);
  return decision;
});

const pullRequest = (ports: SoakPorts, repository: string, number: number) =>
  githubJson(ports, `repos/${repository}/pulls/${number}`, PullRequest);

const soakingPullRequests = Effect.fn("ContractionSoak.soakingPullRequests")(function* (
  ports: SoakPorts,
  repository: string,
) {
  const issues = yield* githubJson(
    ports,
    `repos/${repository}/issues?state=open&labels=${encodeURIComponent(soakingLabel)}&per_page=100`,
    Schema.Array(LabeledIssue),
  );
  return Arr.map(
    Arr.filter(issues, (issue) => issue.pull_request !== undefined),
    (issue) => issue.number,
  );
});

// Returns the number of PRs that could not be evaluated.
export const run = Effect.fn("ContractionSoak.run")(function* (
  ports: SoakPorts,
  context: RunContext,
  mode: Mode,
) {
  const history = yield* makeProductionHistory(ports);
  const numbers =
    mode.kind === "pr" ? [mode.number] : yield* soakingPullRequests(ports, context.repository);
  if (numbers.length === 0) yield* Console.log("No pull requests are soaking");
  const failures = yield* Effect.forEach(
    numbers,
    (number) =>
      pullRequest(ports, context.repository, number).pipe(
        Effect.flatMap((pr) => evaluatePullRequest(ports, context, history, pr)),
        Effect.as(0),
        Effect.catch((error: SoakError) =>
          Effect.as(Console.error(`PR #${number}: ${error.message}`), 1),
        ),
      ),
    { concurrency: 1 },
  );
  return Arr.reduce(failures, 0, (total, failed) => total + failed);
});

/** What the soak check would see in a ledger, one line each, for `--check-ledger`. */
export const ledgerSummary = (ledger: LedgerState): readonly string[] => {
  const serving = ledger.lkgManifest;
  const servedSince = ledger.promotedAt?.[serving.releaseId];
  // servingSince stops at the first entry without a promotion time or source commit.
  const dated = Arr.takeWhile(
    promotionsFromLedger(ledger),
    (entry) => entry.promotedAt !== undefined && entry.manifest.sourceSha !== undefined,
  );
  return [
    `Phase: ${ledger.phase}`,
    `Serving release: ${serving.releaseId}`,
    `Serving source: ${serving.sourceSha ?? "unrecorded"}`,
    `Serving since: ${servedSince === undefined ? "unrecorded" : formatInstant(servedSince)}`,
    `Recorded promotions: ${Rec.size(ledger.promotedAt ?? {})}`,
    `Releases the soak check can date (newest unbroken run): ${dated.length} of ${ledger.history.length + 1}`,
  ];
};

export interface LedgerReader {
  readonly location: string;
  readonly read: Effect.Effect<LedgerState | undefined, SoakError>;
}

// A missing object fails the probe: the soak check would read it as "nothing promoted".
export const checkLedger = Effect.fn("ContractionSoak.checkLedger")(function* (
  reader: LedgerReader,
) {
  const ledger = yield* reader.read;
  if (ledger === undefined) return yield* fail(`Release ledger ${reader.location} does not exist`);
  return [`Read release ledger ${reader.location}`, ...ledgerSummary(ledger)];
});

const loadLedgerBucket = Config.option(Config.String("KVITBIT_ALCHEMY_STATE_BUCKET")).pipe(
  Effect.flatMap((primary) =>
    Option.isSome(primary) && Str.trim(primary.value) !== ""
      ? Effect.succeed(Str.trim(primary.value))
      : Config.String("ALCHEMY_STATE_BUCKET"),
  ),
);

const liveLedger = Effect.gen(function* () {
  const bucket = yield* loadLedgerBucket;
  const object = yield* Config.String("KVITBIT_RELEASE_LEDGER_OBJECT").pipe(
    Config.withDefault("release/prod.json"),
  );
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const gcsToken = Config.option(Config.String("GOOGLE_ACCESS_TOKEN")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
    Effect.flatMap((opt) =>
      Option.isSome(opt) && Str.trim(opt.value) !== ""
        ? Effect.succeed(Str.trim(opt.value))
        : runCommand("gcloud", ["auth", "print-access-token"]).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.flatMap((res) =>
              res.exitCode === 0
                ? Effect.succeed(Str.trim(res.stdout))
                : Effect.fail(
                    SoakError.make({
                      message: res.stderr || "gcloud auth print-access-token failed",
                    }),
                  ),
            ),
          ),
    ),
    Effect.mapError((cause) =>
      SoakError.make({ message: `Could not obtain GCS access token: ${String(cause)}` }),
    ),
  );
  const gcsLedger = yield* makeGcsLedger({
    bucket,
    object,
    accessToken: gcsToken.pipe(
      Effect.mapError((err) => ReleaseError.make({ message: err.message })),
    ),
  });
  const read: Effect.Effect<LedgerState | undefined, SoakError> = gcsLedger.read.pipe(
    Effect.catchIf(
      (error) => error.message === "GCS release ledger request returned 404",
      (missing) => Effect.logDebug("No release ledger yet", missing).pipe(Effect.as(undefined)),
    ),
    Effect.mapError((error) => SoakError.make({ message: error.message })),
  );
  return { location: `gs://${bucket}/${object}`, read } satisfies LedgerReader;
});

const livePorts = Effect.gen(function* () {
  const token = yield* Config.Redacted("GITHUB_TOKEN");
  const api = yield* Config.String("GITHUB_API_URL").pipe(
    Config.withDefault("https://api.github.com"),
  );
  const ledger = yield* liveLedger;
  const client = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const git = (args: readonly string[]) =>
    runCommand("git", [...args]).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.mapError((error) =>
        SoakError.make({ message: `Could not run git ${args[0]}: ${error.message}` }),
      ),
    );
  const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
  const github = Effect.fn("ContractionSoak.github")(function* (request: GitHubRequest) {
    const base = HttpClientRequest.make(request.method)(`${api}/${request.path}`).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeaders({
        accept: "application/vnd.github+json",
        "user-agent": "kvitbit-contraction-soak",
        "x-github-api-version": "2022-11-28",
      }),
    );
    const outgoing =
      request.body === undefined ? base : HttpClientRequest.bodyJsonUnsafe(base, request.body);
    const failed = () =>
      SoakError.make({ message: `GitHub ${request.method} ${request.path} failed` });
    const response = yield* client
      .execute(outgoing)
      .pipe(Effect.timeout("30 seconds"), Effect.mapError(failed));
    const text = yield* Effect.mapError(response.text, failed);
    const body: unknown =
      text === "" ? undefined : yield* Effect.mapError(decodeJson(text), failed);
    return { status: response.status, body } satisfies GitHubResponse;
  });
  return { git, github, readLedger: ledger.read } satisfies SoakPorts;
});

const liveContext = Effect.gen(function* () {
  const repository = yield* Config.String("GITHUB_REPOSITORY");
  const server = yield* Config.String("GITHUB_SERVER_URL").pipe(
    Config.withDefault("https://github.com"),
  );
  const runId = yield* Config.option(Config.String("GITHUB_RUN_ID"));
  return { repository, targetUrl: runUrl({ server, repository, runId }) } satisfies RunContext;
});

const main = Effect.fn("ContractionSoak.main")(function* (args: readonly string[]) {
  const mode = yield* parseMode(args);
  if (mode.kind === "check-ledger") {
    const reader = yield* liveLedger;
    const lines = yield* checkLedger(reader);
    yield* Console.log(Arr.join(lines, "\n"));
    return 0;
  }
  const ports = yield* livePorts;
  const context = yield* liveContext;
  const failed = yield* run(ports, context, mode);
  return failed > 0 ? 1 : 0;
});

if (import.meta.main) {
  main(Bun.argv.slice(2)).pipe(
    Effect.catch((error) => Effect.as(Console.error(String(error.message)), 2)),
    Effect.tap((exitCode) =>
      Effect.sync(() => {
        process.exitCode = exitCode;
      }),
    ),
    Effect.provide([BunServices.layer, FetchHttpClient.layer]),
    BunRuntime.runMain,
  );
}
