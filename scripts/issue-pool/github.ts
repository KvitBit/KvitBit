import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { Command } from "./command";
import {
  approvalNeededLabel,
  awaitingApprovalLabel,
  claimedLabel,
  dependencySecurityLabel,
  type IssueTracker,
  PoolError,
  plannedLabel,
  poolLabels,
} from "./pool";
import { workerBranch } from "./t3";

export const defaultRepository = "KvitBit/KvitBit";

const repoSlug = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/;
const githubSshOrigin = /^(?:[^@/:]+@)?github\.com:([^?#]+)$/i;
const pathSlashes = /^\/|\/$/g;
const gitSuffix = /\.git$/i;

const Repository = Schema.Struct({
  id: Schema.Int,
  full_name: Schema.String,
  owner: Schema.Struct({ id: Schema.Int }),
});
type Repository = typeof Repository.Type;

const Label = Schema.Struct({ name: Schema.String });
const LabelEvent = Schema.Struct({
  id: Schema.Int,
  event: Schema.String,
  label: Schema.optionalKey(Label),
});
const RestIssue = Schema.Struct({
  number: Schema.Int,
  state: Schema.String,
  labels: Schema.Array(Label),
  assignees: Schema.Array(Schema.Unknown),
  pull_request: Schema.optionalKey(Schema.JsonObject),
});
type RestIssue = typeof RestIssue.Type;

const ClosingReferences = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      issue: Schema.Struct({
        closedByPullRequestsReferences: Schema.Struct({
          nodes: Schema.Array(Schema.Struct({ state: Schema.String })),
        }),
      }),
    }),
  }),
});

const closingPullRequests = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      closedByPullRequestsReferences(first: 1) { nodes { state } }
    }
  }
}`;

const api = (run: Command, ...args: string[]) =>
  run({ executable: "gh", args: ["api", "--hostname", "github.com", ...args] });

const decode =
  <A>(schema: Schema.Codec<A, unknown, never, never>, message: string) =>
  (body: string) =>
    Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(
      Effect.mapError(() => PoolError.make({ message })),
    );

const decodeRepository = decode(Repository, "Unexpected GitHub repository identity");
const decodeIssue = decode(RestIssue, "Unexpected GitHub issue response");
const decodeLabels = decode(Schema.Array(Label), "Unexpected GitHub label response");
const decodeClosingReferences = decode(
  ClosingReferences,
  "Unexpected GitHub closing reference response",
);
const decodePullRequests = decode(
  Schema.Array(Schema.Unknown),
  "Unexpected GitHub pull request response",
);

export const resolveRepository = Effect.fn("IssuePool.resolveRepository")(function* ({
  run,
  slug,
}: {
  readonly run: Command;
  readonly slug: string;
}) {
  if (!repoSlug.test(slug))
    return yield* PoolError.make({ message: "--repo must be a GitHub owner/name" });
  const repository = yield* api(run, `repos/${slug}`).pipe(Effect.flatMap(decodeRepository));
  if (repository.id < 1 || !repoSlug.test(repository.full_name)) {
    return yield* PoolError.make({ message: "Unexpected GitHub repository identity" });
  }
  return repository;
});

const matchesRepository = Effect.fn("IssuePool.matchesRepository")(function* (
  run: Command,
  repository: Repository,
  slug: string,
) {
  if (!repoSlug.test(slug)) return false;
  if (Str.toLowerCase(slug) === Str.toLowerCase(repository.full_name)) return true;
  return yield* resolveRepository({ run, slug }).pipe(
    Effect.map((candidate) => candidate.id === repository.id),
    Effect.orElseSucceed(() => false),
  );
});

export const verifyProjectOrigin = Effect.fn("IssuePool.verifyProjectOrigin")(function* ({
  run,
  project,
  repository,
}: {
  readonly run: Command;
  readonly project: string;
  readonly repository: Repository;
}) {
  const origin = yield* run({
    executable: "git",
    args: ["-C", project, "remote", "get-url", "origin"],
  }).pipe(Effect.map(Str.trim));
  const sshPath = githubSshOrigin.exec(origin)?.[1];
  const url = URL.parse(sshPath === undefined ? origin : `ssh://github.com/${sshPath}`);
  if (
    url === null ||
    !Arr.some(["https:", "ssh:", "git:"], (protocol) => protocol === url.protocol) ||
    !Arr.some(["github.com", "ssh.github.com"], (host) => host === url.hostname)
  )
    return yield* PoolError.make({
      message: "The project origin does not match the resolved GitHub repository",
    });
  const slug = Str.replace(gitSuffix, "")(Str.replace(pathSlashes, "")(url.pathname));
  if (!(yield* matchesRepository(run, repository, slug))) {
    return yield* PoolError.make({
      message: "The project origin does not match the resolved GitHub repository",
    });
  }
});

const hasLabel = (issue: RestIssue, label: string) =>
  Arr.some(issue.labels, ({ name }) => name === label);

const isPoolIssue = (issue: RestIssue): boolean =>
  issue.pull_request === undefined &&
  issue.state === "open" &&
  Arr.some(issue.labels, ({ name }) => Arr.some(poolLabels, (label) => name === label));

const isClaimed = (issue: RestIssue): boolean => hasLabel(issue, claimedLabel);

export const githubIssueTracker = Effect.fn("IssuePool.githubIssueTracker")(function* ({
  repository,
  run,
}: {
  readonly repository: Repository;
  readonly run: Command;
}) {
  const base = `repos/${repository.full_name}`;
  const [owner, name] = Str.split(repository.full_name, "/");
  const pages = <A>(path: string, schema: Schema.Codec<A, unknown, never, never>) =>
    api(run, "--paginate", "--slurp", path).pipe(
      Effect.flatMap(
        decode(schema.pipe(Schema.Array, Schema.Array), "Unexpected GitHub pagination response"),
      ),
      Effect.map(Arr.flatten),
    );

  const claimLabelExists = pages(`${base}/labels?per_page=100`, Label).pipe(
    Effect.map((labels) => Arr.some(labels, ({ name: labelName }) => labelName === claimedLabel)),
  );
  const ensureClaimLabel = yield* Effect.cached(
    Effect.gen(function* () {
      if (yield* claimLabelExists) return;
      yield* api(
        run,
        "--method",
        "POST",
        `${base}/labels`,
        "-f",
        `name=${claimedLabel}`,
        "-f",
        "color=5319e7",
        "-f",
        "description=Issue picked up by the autonomous issue pool",
      ).pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          claimLabelExists.pipe(
            Effect.flatMap((found) => (found ? Effect.void : Effect.fail(error))),
          ),
        ),
      );
    }),
  );
  const approvalRequest = Effect.fn("IssuePool.approvalRequest")(function* (number: number) {
    const events = yield* pages(`${base}/issues/${number}/events?per_page=100`, LabelEvent);
    const event = Arr.findLast(
      events,
      (item) => item.event === "labeled" && item.label?.name === approvalNeededLabel,
    );
    if (event._tag === "None")
      return yield* PoolError.make({ message: "Missing approval label event" });
    return event.value.id;
  });
  const currentApproval = Effect.fn("IssuePool.currentApproval")(function* (
    number: number,
    event: number,
    parked: boolean,
  ) {
    const issue = yield* api(run, `${base}/issues/${number}`).pipe(Effect.flatMap(decodeIssue));
    if (issue.state !== "open" || !hasLabel(issue, approvalNeededLabel)) return false;
    if (hasLabel(issue, awaitingApprovalLabel) !== parked) return false;
    return (yield* approvalRequest(number)) === event;
  });
  const parkingState = Effect.fn("IssuePool.parkingState")(function* (
    number: number,
    event: number,
  ) {
    const issue = yield* api(run, `${base}/issues/${number}`).pipe(Effect.flatMap(decodeIssue));
    if (issue.state !== "open") return "closed";
    const parked = hasLabel(issue, awaitingApprovalLabel);
    if (!hasLabel(issue, approvalNeededLabel) || (yield* approvalRequest(number)) !== event) {
      return parked ? "superseded-park" : "superseded";
    }
    return parked ? "parked" : "open";
  });
  const addLabel = (number: number, label: string) =>
    api(run, "--method", "POST", `${base}/issues/${number}/labels`, "-f", `labels[]=${label}`).pipe(
      Effect.flatMap(decodeLabels),
    );
  return {
    list: Effect.gen(function* () {
      const seen = new Set<number>();
      const result: Array<{
        number: number;
        claimed: boolean;
        priority: boolean;
        approval: boolean;
        parked: boolean;
      }> = [];
      for (const label of poolLabels) {
        const issues = yield* pages(
          `${base}/issues?state=open&labels=${label}&per_page=100`,
          RestIssue,
        );
        for (const issue of Arr.filter(issues, isPoolIssue)) {
          if (seen.has(issue.number)) continue;
          seen.add(issue.number);
          result.push({
            number: issue.number,
            priority: Arr.some(
              issue.labels,
              ({ name: labelName }) => labelName === dependencySecurityLabel,
            ),
            approval: hasLabel(issue, approvalNeededLabel),
            parked: hasLabel(issue, awaitingApprovalLabel),
            claimed: Arr.some(issue.labels, ({ name: labelName }) => labelName === claimedLabel),
          });
        }
      }
      return result;
    }),
    approvalRequest,
    releaseApproval: Effect.fn("IssuePool.releaseApproval")(function* (
      number: number,
      event: number,
      parked = false,
    ) {
      if (!(yield* currentApproval(number, event, parked))) return;
      const labels = yield* addLabel(number, plannedLabel);
      if (!Arr.some(labels, ({ name: label }) => label === plannedLabel)) {
        return yield* PoolError.make({ message: "GitHub did not confirm the planned label" });
      }
      if (!(yield* currentApproval(number, event, parked))) return;
      yield* api(
        run,
        "--method",
        "DELETE",
        `${base}/issues/${number}/labels/${approvalNeededLabel}`,
      );
    }),
    clearParking: Effect.fn("IssuePool.clearParking")(function* (number: number) {
      const issue = yield* api(run, `${base}/issues/${number}`).pipe(Effect.flatMap(decodeIssue));
      if (hasLabel(issue, approvalNeededLabel) || !hasLabel(issue, awaitingApprovalLabel)) return;
      yield* api(
        run,
        "--method",
        "DELETE",
        `${base}/issues/${number}/labels/${awaitingApprovalLabel}`,
      );
    }),
    isAvailable: Effect.fn("IssuePool.isIssueAvailable")(function* (
      number: number,
      approval: boolean,
    ) {
      const issue = yield* api(run, `${base}/issues/${number}`).pipe(Effect.flatMap(decodeIssue));
      if (
        !isPoolIssue(issue) ||
        hasLabel(issue, awaitingApprovalLabel) ||
        isClaimed(issue) ||
        issue.assignees.length > 0
      )
        return false;

      if (hasLabel(issue, approvalNeededLabel) !== approval) return false;
      if (approval) return true;

      const references = yield* api(
        run,
        "graphql",
        "-f",
        `query=${closingPullRequests}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `number=${number}`,
      ).pipe(Effect.flatMap(decodeClosingReferences));
      if (references.data.repository.issue.closedByPullRequestsReferences.nodes.length > 0)
        return false;

      const head = encodeURIComponent(`${owner}:${workerBranch(number)}`);
      const branchPRs = yield* api(run, `${base}/pulls?state=open&head=${head}&per_page=1`).pipe(
        Effect.flatMap(decodePullRequests),
      );
      return branchPRs.length === 0;
    }),
    ensureClaimLabel,
    parkApproval: Effect.fn("IssuePool.parkApproval")(function* (number: number, event: number) {
      const current = yield* parkingState(number, event);
      if (current === "superseded-park") return "superseded";
      if (current === "open") yield* addLabel(number, awaitingApprovalLabel);
      const confirmed = current === "open" ? yield* parkingState(number, event) : current;
      if (confirmed === "superseded-park") {
        yield* api(
          run,
          "--method",
          "DELETE",
          `${base}/issues/${number}/labels/${awaitingApprovalLabel}`,
        );
        return "superseded";
      }
      if (confirmed === "parked" || confirmed === "superseded") return confirmed;
      return "pending";
    }),
    comment: (number: number, body: string) =>
      api(run, "--method", "POST", `${base}/issues/${number}/comments`, "-f", `body=${body}`).pipe(
        Effect.asVoid,
      ),
    claim: Effect.fn("IssuePool.claimIssue")(function* (number: number) {
      const labels = yield* api(
        run,
        "--method",
        "POST",
        `${base}/issues/${number}/labels`,
        "-f",
        `labels[]=${claimedLabel}`,
      ).pipe(Effect.flatMap(decodeLabels));
      if (!Arr.some(labels, ({ name: labelName }) => labelName === claimedLabel)) {
        return yield* PoolError.make({ message: "GitHub did not confirm the issue claim label" });
      }
      if (
        !Arr.some(
          labels,
          ({ name: labelName }) =>
            labelName === approvalNeededLabel || labelName === awaitingApprovalLabel,
        )
      ) {
        return true;
      }
      return false;
    }),
    releaseClaim: Effect.fn("IssuePool.releaseIssueClaim")(function* (number: number) {
      const issue = yield* api(run, `${base}/issues/${number}`).pipe(Effect.flatMap(decodeIssue));
      if (!isClaimed(issue)) return;
      yield* api(
        run,
        "--method",
        "DELETE",
        `${base}/issues/${number}/labels/${encodeURIComponent(claimedLabel)}`,
      );
    }),
  } satisfies IssueTracker;
});
