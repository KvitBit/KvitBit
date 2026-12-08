#!/usr/bin/env bun
/**
 * Files or updates deduplicated GitHub issues labeled `approval-needed` for
 * legislation and EPO XSD drift findings so issue-pool routes them to Council.
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type LegislationFinding, type ScanReport, ScanReportJson } from "./manifest";

const APPROVAL_LABEL = "approval-needed";

class TicketPublishError extends Schema.TaggedError<
  TicketPublishError,
  { readonly brand: unique symbol }
>()("TicketPublishError", { message: Schema.String }) {}

const GithubIssue = Schema.Struct({
  number: Schema.Int,
  body: Schema.String.pipe(Schema.NullOr, Schema.optional),
  pull_request: Schema.optional(Schema.Unknown),
});
const GithubIssuePagesJson = GithubIssue.pipe(Schema.Array, Schema.Array, Schema.fromJsonString);

export interface FormattedTicket {
  readonly marker: string;
  readonly title: string;
  readonly body: string;
}

export const formatLegislationTicket = (finding: LegislationFinding): FormattedTicket => {
  const marker = `<!-- kvitbit-legislation-watch:${finding.key} -->`;
  const refMarker = `<!-- kvitbit-legislation-ref:${finding.upstreamRef} -->`;
  const fileList = Arr.join(
    Arr.map(finding.files, (file) => `- \`${file}\``),
    "\n",
  );
  return {
    marker,
    title: finding.title,
    body: `${marker}
${refMarker}

**Kind:** \`${finding.kind}\`
**Source:** ${finding.sourceUrl}

${finding.summary}

### Affected Kvitbit files
${fileList}

### Council validation instructions
1. Read the primary law text or official Finanční správa XSD at the source link above.
2. Determine whether Kvitbit's effective-dated tax rules, constants, or EPO XML generators need changes, keeping prior tax years intact for corrective filings.
3. If changes are needed, specify the exact statutory rule and scope; once released to \`planned\`, the implementing PR must also run \`bun scripts/legislation-watch/scan.ts --update\` so \`formal/legislation-manifest.json\` records the new upstream hashes.
4. If the upstream edit has no effect on Kvitbit's implemented scope, approve a manifest-only refresh PR.
`,
  };
};

export type GhRunner = (args: ReadonlyArray<string>) => Effect.Effect<string, TicketPublishError>;

const parseIssuePages = (raw: string) =>
  Schema.decodeEffect(GithubIssuePagesJson)(raw).pipe(
    Effect.mapBoth({
      onSuccess: (pages) => Arr.flatten(pages),
      onFailure: (cause) =>
        TicketPublishError.make({ message: `Parse GitHub issues failed: ${String(cause)}` }),
    }),
  );

export const publishLegislationTickets = Effect.fn("LegislationWatch.publishTickets")(function* (
  report: ScanReport,
  runGh: GhRunner,
  repository: string,
) {
  if (report.findings.length === 0) {
    yield* Console.log("No legislation or EPO XSD drift detected.");
    return;
  }
  const rawIssues = yield* runGh([
    "api",
    "--paginate",
    "--slurp",
    `repos/${repository}/issues?state=open&labels=${APPROVAL_LABEL}&per_page=100`,
  ]);
  const existing = yield* parseIssuePages(rawIssues);

  for (const finding of report.findings) {
    const ticket = formatLegislationTicket(finding);
    const match = Arr.findFirst(
      existing,
      (item) =>
        item.pull_request === undefined &&
        Predicate.isString(item.body) &&
        Str.includes(ticket.marker)(item.body),
    );
    if (Option.isSome(match)) {
      const currentBody = match.value.body ?? "";
      const refMarker = `<!-- kvitbit-legislation-ref:${finding.upstreamRef} -->`;
      if (!Str.includes(refMarker)(currentBody)) {
        const updated = `${Str.trimEnd(currentBody)}\n\n### Updated upstream drift (${report.scannedAt})\n${refMarker}\n${finding.summary}\n`;
        yield* runGh(["issue", "edit", String(match.value.number), "--body", updated]);
      }
    } else {
      yield* runGh([
        "issue",
        "create",
        "--repo",
        repository,
        "--label",
        APPROVAL_LABEL,
        "--title",
        ticket.title,
        "--body",
        ticket.body,
      ]);
    }
  }
});

const spawnGh: GhRunner = Effect.fn("LegislationWatch.spawnGh")(function* (
  args: ReadonlyArray<string>,
) {
  const proc = yield* Effect.sync(() =>
    Bun.spawn(["gh", ...args], { stdout: "pipe", stderr: "inherit" }),
  );
  const out = yield* Effect.tryPromise({
    try: () => new Response(proc.stdout).text(),
    catch: (cause) => TicketPublishError.make({ message: String(cause) }),
  });
  const code = yield* Effect.tryPromise({
    try: () => proc.exited,
    catch: (cause) => TicketPublishError.make({ message: String(cause) }),
  });
  if (code !== 0) {
    return yield* TicketPublishError.make({
      message: `gh ${args[0] ?? ""} exited with code ${code}`,
    });
  }
  return out;
});

const program = Effect.gen(function* () {
  const reportPath = process.argv[2];
  const repository = process.argv[3];
  if (
    reportPath === undefined ||
    reportPath === "" ||
    repository === undefined ||
    repository === ""
  ) {
    return yield* TicketPublishError.make({
      message: "Usage: tickets.ts <report.json> <owner/repo>",
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs
    .readFileString(reportPath)
    .pipe(
      Effect.mapError((cause) =>
        TicketPublishError.make({ message: `Read ${reportPath} failed: ${String(cause)}` }),
      ),
    );
  const report = yield* Schema.decodeEffect(ScanReportJson)(raw).pipe(
    Effect.mapError((cause) =>
      TicketPublishError.make({ message: `Invalid scan report: ${String(cause)}` }),
    ),
  );
  yield* publishLegislationTickets(report, spawnGh, repository);
});

if (import.meta.main) {
  BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)));
}
