# KvitBit alert inbox workflow

`kvitbit-alert-inbox.ts` defines two T3 Code workflows. `kvitbit-alert-inbox` runs every five
minutes, calls the stateless poller `scripts/alert-inbox/service.ts` with its dedup state, and
starts a `kvitbit-alert-triage` run for each new alert. The triage run investigates the alert in a
fresh worktree and asks a person when it needs a decision.
`kvitbit-alert-inbox-lib/gcm.ts` groups Google Cloud Monitoring (GCM) alerts into investigations.

The T3 runtime runs these two files with Node's type stripping and injects `T3`, `Effect`,
`Schema`, `Option`, `Duration` and `Schedule` as globals. They cannot follow the repo's Effect and
Biome rules, so Biome skips them. `tsconfig.json` in this folder type-checks the helper and its
importers (`gcm.test.ts`, `seed-gcm-investigation.ts`) with index access unchecked and the DOM
`TextDecoder`. Nothing type-checks the workflow file; `workflow.test.ts` loads it against a mock
`T3`.

## Shared t3-workflows library

Version 4 imports `./lib/runtime-v1.ts`, `./lib/drone1.ts` and `./lib/report1.ts`. These files
belong to the private t3-workflows library in `~/.t3/workflows/lib/` on the T3 host. KvitBit does
not vendor them, so the repo copy of the workflow names files that exist only on the host. Keep
those imports as they are: the repo copy must stay byte-identical to the deployed file.

- `safeRuntime` registers v4 with `resumeAfter: []`, keeps `step`, and sends `agent.try` through
  the host's model budget. The budget can stop a run, or ask a quota card through `ask`.
- `DRONE` is the cheap model for the read-only first pass.
- `note` journals one `note/<step>` report record.

`workflow.test.ts` registers a Bun plugin that serves these three imports from in-memory doubles,
so the tests run in CI without `~/.t3/workflows/lib/`. The doubles copy the contract the workflow
relies on, not the library's internals. When the library changes that contract, update the
doubles. The tests cannot detect such a change.

## Deploy

The live copies are `~/.t3/workflows/kvitbit-alert-inbox.ts` and
`~/.t3/workflows/kvitbit-alert-inbox-lib/`. The workflow also needs the t3-workflows library in
`~/.t3/workflows/lib/`, which this repo does not ship. Without it the file fails to load and the
last good version keeps running. To deploy, copy both from this folder:

```sh
cp scripts/alert-inbox/workflow/kvitbit-alert-inbox.ts ~/.t3/workflows/
cp -r scripts/alert-inbox/workflow/kvitbit-alert-inbox-lib ~/.t3/workflows/
```

The T3 server reloads the workflow file when it changes. It loads a changed helper only after a
server restart. If a changed file fails to load, the last good version keeps running and the
Workflows page shows the error.

Every primitive a run calls is a journal key: `step`, `agent`, `ask`, `wait`, `sleep`, `invoke` and
`pullRequests.wait` under their names, `within` as `@pool:<pool>`, and `title`, `tags` and `subject`
by call order (rule 2 of the t3-workflows skill). A replay reruns the body code between them.
Register a workflow under a higher `version`, and keep the old version until its runs finish, when a
change renames, reorders, adds or removes a primitive, changes the body code that decides which
primitives run, or narrows the schema of a journaled result. A change inside a `step` whose earlier
results still decode needs no new version: a replay takes completed steps from the journal and runs
the rest with the new code.

To check that the deployed copies match this folder:

```sh
diff -r ~/.t3/workflows/kvitbit-alert-inbox-lib scripts/alert-inbox/workflow/kvitbit-alert-inbox-lib
diff ~/.t3/workflows/kvitbit-alert-inbox.ts scripts/alert-inbox/workflow/kvitbit-alert-inbox.ts
```

To run the tests against the deployed workflow file instead of this copy, set
`KVITBIT_ALERT_WORKFLOW_FILE=$HOME/.t3/workflows/kvitbit-alert-inbox.ts` before `bun run
test:alert-inbox`. The doubles still replace the deployed `./lib/` imports, so this run checks the
deployed workflow file and not the host library.

## Triage v4

v4 has two tiers. Each model turn passes through the shared model budget.

1. `triage-classify` runs the `DRONE` model in a fresh worktree from the `kvitbit-alert-drones`
   pool (limit 4). The drone is read-only and returns `false_positive`, `resolved_no_code`,
   `needs_fix` or `needs_human`, with `findings` for the next pass.
2. `needs_fix` starts `triage-fix` on Claude Opus in a fresh worktree from the
   `kvitbit-alert-workers` pool (limit 2), with the drone's findings as untrusted notes. It returns
   the v1-v3 triage outcomes.
3. `needs_human` from either pass asks `human-decision` (7 days, at most three rounds). After the
   drone, round 1 starts a fresh Opus worktree. The brief carries the drone's notes, because the
   budget does not let a continuation change its thread's model. After Opus, and in later rounds,
   the decision continues the existing Opus thread with only `thread`, `brief`, `returns` and
   `timeout`.

A failed drone ends the run. The workflow does not retry it on another model, because choosing a
model is a separate decision for a person.

Every v4 ending journals exactly one `note/outcome` (`done`, `warn` for an unanswered question, or
`failed`). A failure, an unanswered question, or three unresolved rounds also tag the run
`needs-attention`. If the guarded agent stops the run (closed budget, "Keep stopped" on a quota
card, an expired card, an interrupted receipt), the workflow records it as a failed attempt with
that note and tag. A skip or an unexpected error passes through unchanged. Quota cards ask through
the workflow's `ask` wrapper. That wrapper sets a 30-minute timeout when the card has none, so an
unanswered card frees its `within` pool slot.

Inbox v4 registers through the same runtime and dispatches triage v4. Its poll stays a bounded
`step.try` without `reconnect`. A failed poll journals `note/poll-failed`, tags the run
`needs-attention`, and stops.

## Delivery state

`kvitbit-alert-inbox/state` holds the poller's dedup state (`knownObjects`, `knownDeliveryHashes`,
`knownDedupKeys`, `knownMessageIds`, `pendingRetries` and `lastScheduledQueue`). Each poll passes it
to the CLI with `--state-json -` and merges the result back with union semantics.

State written before the legacy import was removed also has `migratedLegacySqlite`. That flag
marked the one-time import from the retired systemd service's SQLite database. The workflow no
longer reads it, but its schema keeps the field optional. Keep it there: without it, the next write
would drop the flag, and a rollback to a workflow version that still imports needs it.

## Google Cloud Monitoring grouping (inbox v3)

The inbox recognizes a GCM alert from its signed headers. The alert must come from
`alerting-noreply@google.com`, be DKIM-signed by `google.com`, not be marked sensitive, and have an
`[ALERT - …]` or `[RESOLVED - …]` subject. The inbox body has its HTML stripped, so the poll reads
the archived original with `gcloud --configuration=kvitbit storage cat`. It decodes the MIME parts,
quoted-printable included, and takes exactly one incident link
(`/monitoring/alerting/alerts/0.xxx?…project=…`) and exactly one policy link
(`/monitoring/alerting/policies/<id>`).

- An alert joins the investigation of its exact incident.
- If the incident is new, the alert joins the investigation of the same project, policy and
  resource (the subject without its `[STATE - severity]` prefix). The group's last alert must be at
  most 24 hours older than this one. Each firing moves the window forward.
- If neither matches, the alert opens a new investigation.
- An investigation starts one `kvitbit-alert-triage` run, keyed `alert/<dedupKey>`, for its first
  firing alert. The brief and the human question include the live evidence key and the incident
  count. A new incident after triage ends starts a follow-up run against the same evidence. While
  triage is active, later notifications only add evidence. A resolution never starts a run.
- The investigation tracks `firedIncidentIds` apart from `incidentIds`, so a recovery that arrives
  first cannot suppress the first firing.
- Other alerts are triaged one by one, as before v3. So is a GCM firing whose original cannot be
  fetched in two attempts or whose links are missing or ambiguous. The poll logs a warning and
  counts it in `gcmFallbacks`. Such a resolution starts nothing and keeps its archive URI under
  `gcm/unmatched/<dedupKey>`. The first routing result is saved under `gcm/routes/<dedupKey>`, so a
  retried poll routes the alert the same way.
- Delivery dedup (`kvitbit-alert-inbox/state`) records every alert, grouped or not.
- The poll step is safe to repeat. Evidence is keyed by `dedupKey`, the store writes of one poll run
  in one transaction, and starts are keyed.

Inbox v2 and v3 stay registered without their triggers, so a run in progress at deploy time can
finish. Each one dispatches to the triage version of the same number. Triage v1-v3 stay registered
on raw T3, and their waiting runs keep their questions.

### Store schema

`kvitbit-alert-inbox/gcm/index`:

```json
{ "incidents": { "<incidentId>": { "investigationId": "…", "lastSeenAt": "<iso>" } },
  "groups":    { "[\"<project>\",\"<policyId>\",\"<resource>\"]": { "investigationId": "…", "lastSeenAt": "<iso>" } } }
```

The poll drops index rows whose `lastSeenAt` is more than 14 days old.

`kvitbit-alert-inbox/gcm/investigations/<id>`, where `<id>` is the `dedupKey` of the
investigation's first alert:

```json
{ "id": "…", "projectId": "kvitbit-prod", "policyId": "7274756244850572170", "resource": "…",
  "incidentIds": ["0.…"], "firedIncidentIds": ["0.…"],
  "triageRunKey": "alert/<dedupKey>" | null, "triageDedupKey": "…" | null,
  "openedAt": "<iso>", "lastSeenAt": "<iso>", "evidenceCount": 24,
  "evidence": [{ "dedupKey": "…", "objectKey": "…", "archiveUri": "gs://…", "incidentId": "0.…",
                 "state": "firing" | "resolved", "alertAt": "<iso>", "subject": "…" }] }
```

`evidence` keeps the newest 500 entries, and `evidenceCount` counts all of them. To inspect the
store, run `t3 workflow store list kvitbit-alert-inbox/gcm/`.

### Seeding from past runs

```sh
bun scripts/alert-inbox/workflow/seed-gcm-investigation.ts \
  --since 2026-12-20T00:00:00Z --until 2026-12-21T00:00:00Z \
  [--triage-dedup-key <dedupKey of the run already investigating>] [--apply]
```

The script reads `~/.t3/userdata/statev2.sqlite` read-only and fetches each original with the
pinned gcloud configuration. It groups the alerts with the helper the workflow uses. Without
`--apply`, it prints `{key, value}` lines and a summary on stderr. With `--apply`, it writes the
rows with `t3 workflow store set`, index last, and refuses when a GCM row already exists. Seed
immediately before deploying a grouping change: a new alert that arrives first opens its own
investigation.
