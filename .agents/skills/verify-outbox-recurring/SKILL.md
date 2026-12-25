---
name: verify-outbox-recurring
description: "Model-check recurring issuance and the delivery outbox (one document per schedule occurrence, the schedule advance, delivery workflow start after commit, OutboxReconcile recovery, at-least-once email) with TLA+, and replay the model's paths on the real @kvitbit/core. Use before merging any change to packages/core/src/modules/recurring/**, packages/core/src/modules/documents/deliveries/**, CoreStore.afterCommit or transaction frames in packages/core/src/store/, formal/outbox/**, packages/core/src/modules/notifications/{emit,steps,jobs,repo,topics}.ts (Member Alerts, ADR-0009), or the J1-J4 rules in docs/design/core-ports.md, and when an email, an alert or a recurring invoice goes missing or out twice."
---

# Verify the recurring issuance outbox

ADR-0005 Tier 1 check for `@kvitbit/core` (core-ports 7.2, 7.3 and rules J1-J4). The five checks cover recurring delivery, Member Alerts, and quiet hours.

- `outbox.recurring`: a bounded TLC run of `formal/outbox/OutboxRecurring.tla`. Within its bounds it covers every interleaving of recurring job runs, crashes, duplicate starts and provider failures.
- `outbox.replay`: `formal/outbox/outbox.replay.test.ts` drives the real core (`CoreModulesLive` on TestCore's memory ports and fakes) along the model's paths. Each test name lists the model actions it replays.

- `outbox.alerts`: a bounded TLC run of `formal/outbox/AlertFanout.tla` (emit, fan-out, claim, dispatch, give-up, `reconcileStaleAlerts`).
- `outbox.alerts-quiet`: a bounded TLC run of the same spec with quiet hours on (ADR-0011: deferred rows, `releaseDeferred`), config `AlertFanout_quiet.cfg`.
- `outbox.alerts-replay`: `formal/outbox/alerts.replay.test.ts` drives the real notifications steps along that model's paths.

Terms: a bounded TLC pass is verification within the stated bounds. The replay tests are example tests of the real code, not verification.

## Run

From the repo root (TLC 1.7.4 and JDK 17 come from `formal/toolchain/`; Bun 1.4.2 per `packageManager`, last run with Bun 1.4.4):

```sh
bun run verify:formal --only outbox.recurring --only outbox.replay
```

Expected: `PASSED: 2 passed`, about 40 s. The base passes, all eleven mutants report a violation, and the replay gives 12 pass, 0 fail. The base explores 9,281 distinct states; the TLC log's last line gives that count. The nightly wide bounds run with `bun run verify:formal --wide --only outbox.recurring` (about 3 minutes, 195,456 distinct states). To run one harness alone: `bun test ./formal/outbox/outbox.replay.test.ts`. TLC logs are in `formal/.cache/logs/outbox.recurring.*.log`.

Read every TLC result, pass or counterexample, with the `/statechart` skill. Run it on `formal/outbox/OutboxRecurring.tla` with the config in question, from a scratch folder outside the repo. Its report gives the shortest path to each broken rule as steps in plain words. A view module that labels the states per occurrence ("email queued", "email claimed", "delivery job died") makes the paths readable. The base has more states than the chart budget, so `/statechart` draws only bug paths.

## Does my change touch this?

Yes, if the diff touches a file below, or anything that changes what one transaction does in it. That includes the schedule row lock, `updateSchedule`'s revision check, the `schedule_runs` or `documents(schedule_id, occurrence)` unique indexes, the order of writes inside `issue` or `send`, where `jobs.start` is called, and how `claim`, `dispatch`, `giveUp` or `deliver` treat each status. `formal/manifest.json` lists the exact `coveredFiles` with sha256s. `bun run verify:formal --check-digests` names a covered file that changed.

| Covered file (packages/core/src/) | Guarded symbols |
|---|---|
| `modules/recurring/issuance.ts` | `RecurringIssuance.issue` (`issueLocked` 324-406; the advance and `requestWake` 400-404), `.send` (`sendLocked` 408-451), `.run` (225), `.pendingSends` (258), `.sweep` (`makeSweep` 290), `.check` (280) |
| `modules/recurring/repo.ts`, `sweep.ts` | `lockSchedule`, `updateSchedule` (CAS), `findRun`/`insertRun`/`updateRun`, `pendingSendRuns`, `issueEligibility`, `occurrenceAfter`, `decideDue` (its `SweepDecision.revision` gives the sweep the wake's workflow key) |
| `modules/recurring/wakeups.ts` | `requestWake` (afterCommit `RecurringWakeups.schedule`), `wakeKey`, `wakeStatus`/`checkWake` (Due, Early, Superseded) |
| `modules/documents/deliveries/send.ts` | the queued insert (244), `afterCommit(jobs.start(...))` (296) |
| `modules/documents/deliveries/steps.ts` | `claim` (105), `dispatch` (135), the record transaction (177), `giveUp` (213), `deliver` (228), `reconcileStaleDeliveries` (252) |
| `modules/documents/deliveries/jobs.ts`, `repo.ts` | `DeliveryJobs.start`, `DeliveriesRepo.lock`/`update`/`findStaleQueuedOrSending` |
| `modules/documents/record.ts` | direct `origin` fields (`scheduleId`, `occurrence`) and the `documents(schedule_id, occurrence)` unique key (`record.ts` `SCHEDULE_OCCURRENCE`) |
| `store/memory.ts`, `store/CoreStore.ts` | `transaction` (133): hooks passed to the parent only on commit (278), `drainAfterCommit` after the outermost commit (291); `afterCommit` |

## What it promises

Each property is declared in `OutboxRecurring.cfg` (and `_wide.cfg`).

| Property | Promise | Harm if broken |
|---|---|---|
| `OneDocumentPerOccurrence` | A schedule issues at most one document per occurrence, across concurrent runs, retries and crashes. | The customer is billed twice and a document number is used up. |
| `NextFollowsIssued` | `next_occurrence` advances by compare-and-set, one occurrence per issued document. | An occurrence is skipped (never billed) or billed again. |
| `OneDeliveryPerOccurrence` | An issued run queues one delivery, and its run row records it. | The invoice email goes out twice, or the run shows no delivery. |
| `StartedOnlyCommitted` | A DocumentDelivery workflow starts only for a delivery row that committed (J1). | A workflow runs for a delivery that rolled back. |
| `SentImpliesAccepted` | A delivery is marked `sent` only after the provider accepted it. An `outcome_unknown` reply is explored both ways (taken, not taken), so recording it as sent breaks this. | The app shows "sent" for an email that never left. |
| `FailedOnlyAfterCall` | A delivery is marked `failed` only after a provider call. | An email is given up without ever being tried; `NoLostSend` alone would accept that. |
| `FailedOnlyWhenJustified` | ... and only because the provider rejected it, or an execution used up its `MaxAttempts` retryable attempts; never while a retry remains. | A transient provider hiccup fails an invoice email for good. |
| `EveryOccurrenceIssued` (liveness) | Every due occurrence eventually gets its document. | A recurring invoice silently never appears. |
| `NoLostSend` (liveness) | Every occurrence's email ends `sent` or `failed` after a rejection or giveUp. It is never left `queued` or `sending` (at least once, duplicates allowed). | An invoice is issued and the customer never gets the email, with nothing visible failing. |

Model actions and the code they stand for. Each is one transaction or one external call:

- `SweepStart`, `DupStart`: a RecurringIssuance start of `run` for the next occurrence. The primary start is the exact-time wake that the last schedule write (create, edit, resume, health resume, or `issueLocked`'s advance) requested after commit, keyed `scheduleId:occurrence:revision` (`wakeups.ts` `requestWake`, `wakeKey`). The wake sleeps until the occurrence's Prague midnight plus a minute, and `RecurringIssuance.check` reads the schedule under its lock: `Superseded` (detached, paused, deleted, or another revision or occurrence) ends the wake without a run, and `Early` sleeps again. The daily RecurringSweep (00:05 Prague) starts the same key as the safety net for a lost wake. A duplicate or stale start is a workflow retry, a second tick, a wake whose `check` passed before a concurrent advance, or a run that read an older `next_occurrence`. `check` is a read-only transaction that only removes starts, so it adds no model action.
- `IssueCommit`: the issue transaction. It takes the lock, then replays an issued run or skips an ineligible one. Otherwise it calls `Documents.issue` plus `links.link` (savepoint), upserts the run as `issued`/`pending`, and advances `next_occurrence` with CAS.
- `SendCommit`: the send transaction. Under the lock, `Documents.send` (savepoint) inserts a `queued` delivery and registers `afterCommit(jobs.start)`, and the run records `queued`. A queued run replays.
- `Hook`: the afterCommit drain starts DocumentDelivery, keyed by the delivery id. A start for a live execution attaches to it, so the model gives each delivery one execution slot.
- `Claim`, `Dispatch(ok | not_accepted | unknown_sent | unknown_lost | rejected)`, `Record`, `GiveUp`: the delivery steps. `unknown_sent` and `unknown_lost` both report `outcome_unknown`; the provider took the message in the first and not in the second.
- `ReconcileRecurring`: OutboxReconcile through `pendingSends`, which reruns `run`. `ReconcileDelivery`: `reconcileStaleDeliveries` (J1a) selects `queued` and `sending` rows through `findStaleQueuedOrSending` and calls `DeliveryJobs.start` with the delivery id; the restarted job runs `deliver`. A start for a live execution attaches to it, so the action fires only for a delivery whose execution is not live.
- `CrashWorker`, `CrashDelivery`: a process dies. Open transactions roll back and pending afterCommit hooks are lost. The crash points are a recurring job (any step), and a delivery execution at `claim`, `dispatch` (claimed, before the provider call: H3), `record` (after the provider call) and `giveup`.

## Hypothesis H3 (crash between claim and send): fixed at 154383a

- **Confirmed at core scope (77a5bb7):** core had no restart path for a claimed delivery, and nothing in core ever sent it again.
- **Fixed at 154383a:** `reconcileStaleDeliveries` (`steps.ts:208`) over `DeliveriesRepo.findStaleQueuedOrSending` (`repo.ts`) is the delivery half of OutboxReconcile (core-ports J1a). Integration runs it from the OutboxReconcile cron with a 2-minute threshold.
- **Refuted, bounded, for the code at 154383a:** the base pass below.

The path at 77a5bb7. A delivery job dies after `claim` committed `sending` and before the provider call:

1. A recurring run issues the occurrence; the send transaction queues the delivery and records the run `send: "queued"` (`issuance.ts:351-355`); the job starts after commit.
2. The job's `claim` moves the delivery `queued -> sending` (`steps.ts:73-98`).
3. The job's process dies before `dispatch` calls the provider.
4. The recurring reconcile skips the run: `pendingSendRuns` selects only runs with `send: "pending"` (`recurring/repo.ts:300-305`). A rerun of the occurrence replays `Queued` without starting a job (`issuance.ts:326-328`). The sweep has nothing due.
5. Core had no query for `queued` or `sending` deliveries, so the delivery stayed `sending` and the provider got no call. A crash between the send commit and the job start stranded the delivery `queued` in the same way.

How the reconcile recovers it. A row is stale when its `updatedAt` is older than the threshold. `claim` and every recorded dispatch attempt advance `updatedAt`, so a job that is still working is selected only after it has been silent for the threshold, and its restart attaches to the live execution by key (J1). The restarted job runs `deliver`:

1. `claim` re-checks eligibility for a `queued` or `sending` row (J3, `steps.ts:79-81`): a queued row becomes `sending`, a `sending` row stays `sending`, and an ineligible row (document cancelled meanwhile) is `skipped` before any further provider call. A skipped `sending` row keeps `lastOutcome: outcome_unknown`, because the job may have died after the provider accepted it, so an automatic reminder's step stays taken (`record.ts` `isReleased`; test "a claimed reminder skipped on restart keeps its step" in `reminders.test.ts`). The model leaves J3 out (the document stays sendable), so it sees only the first two.
2. `deliver` dispatches any non-terminal status (`steps.ts:188-191`).
3. `dispatch` sends a `sending` row (`steps.ts:105`) with `idempotencyKey: row.id` (`steps.ts:132`).

Evidence: the replay test "H3: Claim, CrashDelivery(dispatch), ReconcileRecurring, SweepStart, ReconcileDelivery, ..." runs steps 1-4, shows that two `pendingSends` passes, a rerun and a sweep tick still find no work, then runs the real reconcile pass: it restarts the delivery, the email goes out once with the delivery id as key, and a second pass restarts nothing. In the model, mutants `no-reconcile-h3` and `no-reconcile-lost-start` remove the reconcile and break `NoLostSend`. Product tests for the threshold, the cross-Workspace selection and a failing start are in `packages/core/test/modules/documents/deliveries/reconcile.test.ts`.

## Mutants (each must fail)

All are `.cfg` files over the same spec. Each flips flags (constants). Most are a single break. `no-occurrence-guard` is a compound break (three guards at once; the single-guard runs in the coverage record show each guard alone suffices). The `no-reconcile-*` mutants remove `reconcileStaleDeliveries` (the code before 154383a). Mutants run with 1 occurrence, 1 crash, 1 provider failure and 1 attempt unless noted.

| Mutant | Break | Fails with |
|---|---|---|
| `no-occurrence-guard` | `LockSchedule`, `CasAdvance`, `UniqueLink` off (each alone keeps the invariant) | `OneDocumentPerOccurrence`: two runs read `next = 1`, both issue |
| `no-replay-guard` | `ReplayGuard` off (`issuance.ts:333`) | `NoLostSend`: a crash after the issue commit; every rerun is Skipped `not_next`, so the send is never queued |
| `start-before-commit` | `StartAfterCommit` off (`send.ts:296`) | `StartedOnlyCommitted`: the job starts, then the send transaction rolls back |
| `no-reconcile-h3` | `DeliveryReconcile` off (`steps.ts:252` removed), crash only at `dispatch` | `NoLostSend`: the H3 path above (deadlock allowed so TLC reports the liveness break) |
| `no-reconcile-lost-start` | `DeliveryReconcile` off, crash only in a recurring job | `NoLostSend`: the afterCommit start is lost, the delivery stays `queued` |
| `no-send-replay-guard` | `SendReplayGuard` off (`issuance.ts:421-425`: the queued replay and the pending-only check) | `OneDeliveryPerOccurrence`: a second run queues a second delivery |
| `skip-occurrence` | `AdvanceBy = 2` (2 occurrences, no crash) | `NextFollowsIssued`: occurrence 2 is before `next` but never issued |
| `skip-occurrence-liveness` | as `skip-occurrence`, liveness only (deadlock allowed) | `EveryOccurrenceIssued` |
| `claim-fails` | `ClaimFailsQueued`: claim marks a queued delivery `failed` | `FailedOnlyAfterCall` (the reviewer's case: `NoLostSend` alone passes it) |
| `record-unknown-as-sent` | `RecordUnknownAsSent`: record stores `outcome_unknown` as `sent` | `SentImpliesAccepted`: `unknown_lost` recorded `sent` |
| `give-up-early` | `GiveUpEarly`, with `MaxAttempts = 2`: the first retryable failure gives up | `FailedOnlyWhenJustified` (the reviewer's round 2 case: every other property passes it) |

Temporal mutants declare only the one liveness property they target under `PROPERTIES`, so their temporal violation can only be that property.

## Bounds and assumptions

- Base: 1 occurrence, 2 recurring workers, 2 crashes at any crash point, 1 duplicate or stale start, 2 provider failures (any of the 4 failure outcomes), and 2 dispatch attempts per execution, so both a retry and a giveUp are reachable. Wide (nightly): 2 occurrences, 1 provider failure, 2 attempts.
- Recurring starts: the model's `SweepStart` and `DupStart` are free and cover both the exact-time wake and the daily sweep. `check` only ends or delays a wake, so it removes starts and adds none. Liveness (`EveryOccurrenceIssued`) rests on the daily sweep alone, which the code keeps as the safety net for a lost or failed wake start. Not checked here (integration, `apps/server/src/runtime/recurringWake.ts` and `crons.ts`): the durable sleep, `Early` re-sleeps, that a current wake never ends without issuing, and that a completed workflow key never blocks a later legitimate run (each schedule write and each advance bumps the revision and so the key).
- Fairness is per component: the sweep and the recurring reconcile get strong fairness (lock waits make them flicker), the delivery reconcile, each job execution and each delivery execution get weak fairness. Crashes, duplicate starts and provider failures get no fairness and are bounded.
- Bundled steps: a start (sweep, duplicate or reconcile) is bundled with the job's entry into the issue transaction. Dispatch's row read, render and provider call are one step; a crash between the read and the call is the same state as a crash before the read. Neither split adds a state the model can tell apart.
- One execution slot per delivery: a re-start attaches to a live execution (J1, by key), so two overlapping dispatches of one delivery are not modelled. They could only add provider duplicates, which `NoLostSend` allows. The pg-contention list covers the overlap.
- Each transaction is one atomic step, which holds because the schedule row lock serializes them and the memory store runs one transaction at a time (`memory.ts:163`). Postgres locking is not checked.
- J3 re-checks (document cancelled, reminder no longer due), pauses on Documents failures, the contact-email guard (`issueLocked` pauses before `Documents.issue` when an auto-send schedule's Contact has no billing email, writing a `failed` run and no document, like a Documents failure), the catch-up cap, detach and edits are left out: the document stays sendable and the schedule active. Reminders and invitations are not modelled.
- `DeliveryReconcile = TRUE` in the base is `reconcileStaleDeliveries`. The model has no clock: the staleness threshold only delays the action, so the model lets it fire at any time once the delivery's execution is not live. Whether integration schedules the cron is not checked.
- The provider is assumed not to dedupe, so `smtp` counts every acceptance. The CaptureEmailSender fake does dedupe by key, and the replay asserts the key.
- DocumentDelivery attach-by-key is modelled from J1, because no workflow is defined in core yet. `DeliveryJobs.start` must give a restart of a live execution no second execution, and must run `deliver` again when it finds a finished execution while the row is still `queued` or `sending` (a workflow that failed after `claim`; Effect's `Workflow.execute` would only return the stored exit). The model's `ReconcileDelivery` assumes both. Integration owns that binding (`jobs.ts` doc), and no core check covers it.

## Replay harness and seams

The replay tests use TestCore's `InMemoryCorePorts`, `CoreReposMemory` and `TestCoreFakes` under the real `CoreModulesLive`, with a TestClock at 2026-11-23T09:00Z. The crash seams all exist in the code:

- A `RecurringRepo` wrapper whose `updateRun` dies once inside the send transaction.
- A `DeliveryJobs` whose `start` dies: the hook failure is only logged, and the commit stands. The test prints a `CoreStore.afterCommit failed` log line on purpose.
- An `EmailSender` wrapper that dies after the provider accepted.
- For H3 and the crash before giveUp (after one, and after two retryable failures, the base's `MaxAttempts`), the next step is simply not run.

`ReconcileDelivery` is the real `reconcileStaleDeliveries(120_000)` after `TestClock.adjust("3 minutes")`. TestCore's `DeliveryJobsMemory` only records starts, so the harness then runs `deliver` for each delivery the pass started (Hook). The lost-start test passes a recording `DeliveryJobs` to the pass, because its scenario's `DeliveryJobs` always dies.

The job's sealed System caller is the one a RecurringSweep tick hands to its `start` callback (`issuance.ts:301`), so the harness needs no internal import.

The wake test reads `RequestedRecurringWakes` (TestCore's `RecurringWakeupsMemory`): `Templates.schedule` requests TODAY's wake after commit, the sweep's decision has the same `wakeKey`, `check` returns `Due`, `run` issues, the advance requests the next occurrence's wake at a higher revision, the spent wake then checks `Superseded`, and the next one `Early` at `wakeDueAt`. A revision-only supersede (an edit that keeps the occurrence) is covered by `packages/core/test/modules/recurring/wakeups.test.ts`, not the replay.

Seams that core lacks (do not patch product code for them; integration owns them):

- No workflow engine in core, so attach-by-key and Activity retries are not exercised. The harness calls `deliver`, `dispatch` and `giveUp` itself.

The pg-contention job (`*.contention.ts`) should later cover:

- Two `issue` transactions, and `issue` against `send`, on one schedule under `SELECT ... FOR UPDATE`.
- The `updateSchedule` revision CAS, and the `schedule_runs` and `documents(schedule_id, occurrence)` unique indexes, under READ COMMITTED.
- A `claim` row lock against a concurrent record transaction.
- A reconcile re-dispatch that overlaps a live dispatch (two dispatches read `sending`).
- afterCommit hooks firing only after the real COMMIT, never inside a savepoint.
- `pendingSendRuns` and `findStaleQueuedOrSending` racing a committing send.

## When a check fails

- **Base violation (exit 12/13 on `OutboxRecurring.cfg`)**: read the path with `/statechart`, then replay it in `outbox.replay.test.ts` one step per action. If the real code does it too, it is a bug. Report the counterexample in the code's nouns and keep the property strict. If the real code does not, the model drifted from the code; fix the model and say which action was wrong.
- **A mutant passes**: the model no longer depends on that guard, usually because an edit made the guard's action unreachable. Fix the model.
- **The H3 replay fails before its reconcile pass**: a recurring entry point (pendingSends, the rerun, the sweep) now starts a claimed delivery. Check that this is intended and update the test and the H3 section. If it fails after the pass, the delivery reconcile no longer recovers the delivery: treat it as a bug.
- **A replay test fails**: compare its steps with the action list above. A deliberate behavior change (for example claim now skipping `sending` rows) is drift: update the model action, the replay and this skill in one change. Anything else is a bug.
- **Digest drift only** (`--check-digests`): run `/maintain-formal-verification-skill` and classify the check as in sync, updated, bug or blocked.

## Member Alerts (ADR-0009)

Run: `bun run verify:formal --only outbox.alerts --only outbox.alerts-replay`. Expected: `PASSED: 2 passed`, about 3 minutes on the 2026-12-01 run. The base passes with 88,940 distinct states (157 s that run), all seven mutants report a violation, and the replay gives 16 pass, 0 fail. The base timeout is 360 s.

Quiet hours (ADR-0011) share the model under `QuietHours = TRUE`, which only `outbox.alerts-quiet` sets (the base keeps it off, so its state count is unchanged). `FanoutRun` may write its new rows `deferred` (`steps.ts` `fanoutUser`, `queuedDelivery`); the model has no clock, so whether a fan-out falls in the window is a free choice, and the critical bypass is that choice being "no". `FanoutHook` starts only `queued` rows, `Claim` returns a `deferred` row untouched (`ClaimSkipsDeferred`), and `ReconcileDelivery` reads only `queued` and `sending` rows. `Release` is `releaseDeferred`: one transaction moves every deferred row to `queued`, and `ReleaseHook` starts their dispatch after commit (`ReleaseStart`); `ReleaseCrash` loses those starts, and `ReconcileDelivery` recovers the queued rows. In the code a release runs from the release wake that `fanout` requests after commit for each deferred row's window end (`NotificationTimers.release`; a retried fan-out requests it again), which passes its own instant as `notBefore` so a clock a little behind still releases the rows, and from housekeeping's daily pass (`crons.ts` `notificationDigestSweep`), which recovers a lost wake. The model's Release fires at any time with weak fairness, which covers both; the `notBefore` cutoff is timing and only the replay checks it. Run: `bun run verify:formal --only outbox.alerts-quiet` : expect `PASS` with 15,767 distinct states (about 12 s), and both mutants report a violation.

Push (ADR-0010) shares the model: `device[u]` is the target device's non-revoked state and joins `Eligible` (the J3 `deviceIneligible` re-check), `Churn` may revoke it, and the provider outcome `token_invalid` makes `Record` revoke the device and fail the row without retry (`steps.ts` `sendPush`, `dispatch`). The model allows `token_invalid` on every key, which over-approximates email.

Covered files: `modules/notifications/{emit,steps,jobs,repo,topics}.ts`, `store/{memory,CoreStore}.ts` and `apps/server/src/runtime/workflows.ts` (the dispatch workflow: claim, dispatch retried while `NotificationRetry`, give-up). The `NotificationRelease` and `DigestWake` workflows in `workflows.ts` (durable sleep to the window end or digest slot, then one retried activity) are integration: the model's Release abstracts their timing, and digests are not modelled.

| Property | Meaning | Mutant that breaks it |
|---|---|---|
| `OneEventPerDedupeKey` | one `alert_events` row per (Workspace, dedupe key) | `no-event-dedupe` |
| `OneInboxRowPerUserDedupe` | one inbox row per user per event under duplicate fan-out | `no-inbox-dedupe` (status guard and unique key both off; either one alone holds it) |
| `StartedOnlyCommitted` | fan-out starts only for a committed event | `start-before-commit` |
| `NoDeliveryToIneligible` | every provider call follows a claim that found the recipient a live Member, in a targeted role, with an existing account (and, for push, a non-revoked own device) | `no-claim-recheck`, `no-sending-recheck` |
| `NoCallToDeadToken` | once dispatch recorded a push token as invalid, the token gets no further call; a crash before that record may repeat the call once (at-least-once) | `no-token-revoke` |
| `NoLostAlert` (temporal) | a committed event is fanned out; a queued delivery reaches sent, failed or skipped | `no-reconcile` |
| `DeferredNotSentEarly` | a deferred row gets no claim to `sending`, no provider call and no acceptance before a committed release moved it to `queued` | `send-deferred-early` (claim treats a deferred row like a queued one; a duplicate dispatch start sends it) |
| `DeferredDelivered` (temporal) | every deferred row is released, and every released row reaches sent, failed or skipped | `release-no-start` (release without `afterCommit(startDispatch)`, with OutboxReconcile off and no crash: with the reconcile on, the queued row is still recovered, so the mutant turns it off) |

`NoDeliveryToIneligible` is checked at the claim. A change between that claim and the provider call is not checked. That includes the durable sleep between dispatch retries, which re-runs `dispatch` without a new claim.

Able-to-fail gate on the real code (2026-11-30, scratch break, `bun test ./formal/outbox/alerts.replay.test.ts`, then `git checkout`):

| Break | File | Caught by |
|---|---|---|
| `jobs.startFanout` without `afterCommit` | `notifications/emit.ts:71` | 1 fail: "StartedOnlyCommitted: ..." |
| `claim` without `ineligible` (`reason = null`) | `notifications/steps.ts:194` | 4 fail: every "NoDeliveryToIneligible: ..." |
| A `sending` row returned without the re-check | `notifications/steps.ts:197` | 1 fail: "...ReconcileDelivery re-checks the sending row" |
| `findStaleEvents` result dropped | `notifications/steps.ts:318` | 1 fail: "NoLostAlert: HostCrash before HostHook..." |
| `fanout` restarts no queued sends | `notifications/steps.ts:148` | 10 fail |
| `claim` sends a deferred row (`row.status === "deferred"` check removed) (2026-12-01) | `notifications/steps.ts` `claim` | 1 fail: "FanoutRun(quiet), ... Release, ReleaseHook, ..." (the stray dispatch sends) |
| `releaseDeferred` registers no `afterCommit(startDispatch)` (2026-12-01) | `notifications/steps.ts` `releaseDeferred` | 1 fail: the same test (no Dispatch start after release) |
| Fan-out writes every row `queued` (no deferral) (2026-12-01) | `notifications/steps.ts` `queuedDelivery` | 2 fail: both quiet-hours tests |
| `findStaleDeliveries` also reads `deferred` rows (2026-12-01) | `notifications/repo.ts` | 1 fail: "FanoutRun(quiet), ..." (the reconcile restarts a deferred row) |
| `fanout` requests no release wake (the `NotificationTimers.release` afterCommit loop removed) (206a1d2a) | `notifications/steps.ts` `fanout` | 1 fail: "FanoutRun(quiet), ..., Release(wake), ..." (no Release timer recorded) |
| `releaseDeferred` ignores `notBefore` (cutoff is always now) (206a1d2a) | `notifications/steps.ts` `releaseDeferred` | 1 fail: the same test (the wake a minute early releases nothing) |
| Status guard off alone | `notifications/steps.ts:143` | none: the `notifications(user_id, alert_event_id)` unique key is the backstop (model: `no-inbox-dedupe` needs both off) |

## Updating

1. For an intended change, update the action in `OutboxRecurring.tla` (cite file:line), the matching replay test, and this skill in the same change.
2. Rerun both checks, `bun run verify:formal --wide --only outbox.recurring`, and the able-to-fail breaks below for the actions you touched.
3. Run `bun run verify:formal --update-digests --only outbox.recurring --only outbox.replay`, in a commit separate from product fixes.
4. Move the sync commit only after you confirm that the model describes the covered code at the new commit.

## Coverage record

- Sync commit `d81323c1e` (in sync: `apps/server/src/runtime/workflows.ts` updates `ImportLeaseExpiryWorkflow` to re-sleep in place on early wakes with an unchanged lease deadline, leaving recurring issuance, alert fan-out, claim, dispatch, quiet-hours deferral, and release unchanged; `outbox.alerts` (88,940 distinct states, 7 mutants), `outbox.alerts-quiet` (15,767 distinct states, 2 mutants), and `outbox.alerts-replay` (16 pass) rerun green).
- Sync commit `b12dfea60` (in sync: `apps/server/src/runtime/workflows.ts` registers `ImportLeaseExpiryWorkflow` and logs causes in retry/lookup error handlers for `no-dropped-error-argument` without changing recurring issuance, alert fan-out, claim, dispatch, quiet-hours deferral, or release steps; `outbox.alerts`, `outbox.alerts-quiet`, and `outbox.alerts-replay` rerun green).

- Sync commit `335892723` (in sync, ADR-0016): `topics.ts` gained 9 opt-in business topics (`defaultEnabled: false`), `emit.ts` added `SuppressBusinessAlerts` for bulk import suppression, `steps.ts` widened `notification_deliveries` to include `channel = 'webhook'` (personal webhooks, reusing quiet-hours `deliver_after` and J3 recheck; modelled directly in `verify-mcp-webhooks`), and `workflows.ts` passed `attempt` to `deliverWebhook`. `outbox.alerts` (88,940 distinct states, 7 mutants), `outbox.alerts-quiet` (15,767 distinct states, 2 mutants), and `outbox.alerts-replay` (16 pass) all passed on Bun 1.4.4.

- Sync commit: `d8f312f54` (in sync: `recurring/{issuance,sweep}.ts`, `deliveries/{send,steps}.ts`, `store/{CoreStore,memory}.ts`, and `outbox.replay.test.ts` only renamed `*Shape` types to `*Service` and refactored nested ternaries; recurring, alerts, quiet-hours models, mutants, and replays rerun green).

- In sync at `31f06a998` for recurring issuance, alert dispatch, quiet hours and their replays. The new table metadata and transaction buffer signal a change to readers after commit. They leave occurrence selection, workflow starts, retry guards and delivery decisions unchanged.

- Sync commit `535cb148` (in sync: `runtime/workflows.ts` changed only inside the `DataExport` build (the Tax Profile table is archived only when the export row allows it); fan-out, claim, dispatch, release and digest workflows are unchanged. `outbox.alerts` base 88,940 distinct states (141.8 s), seven mutants violate; `outbox.alerts-quiet` base 15,767 distinct states, both mutants violate; replay 16 pass; all three PASS in 178.5 s on Bun 1.4.4.)
- Sync commit `206a1d2a` (2026-12-07; commits read: 0ed36d46, cc4c33fa, a66f8e9e, 01476f30, db392dd1, 95313e79, 206a1d2a since the last confirmed digests at 00db25fb).
  - `outbox.recurring`, `outbox.replay`: updated. RecurringIssuance is now started mainly by exact-time wakes that `issueLocked`'s advance and the schedule writes request after commit (`wakeups.ts`, now a covered file); the daily RecurringSweep starts the same `scheduleId:occurrence:revision` key (`SweepDecision.revision`). `check` is a read-only locked read that only ends (`Superseded`) or delays (`Early`) a wake, so the model's actions are unchanged: `SweepStart`/`DupStart` now also stand for wake starts (TLA comments and line references refreshed, no semantic edit, bounds unchanged). The replay gained "SweepStart(wake), IssueCommit: ..." (12 tests). Base 9,281 distinct states, eleven mutants violate as listed, replay 12 pass; wide (`--wide`, 2 occurrences) passed with 195,456 distinct states (126.7 s; 137.3 s with the mutants). Breaks: the three 206a1d2a rows in the able-to-fail table.
  - `outbox.alerts`, `outbox.alerts-quiet`, `outbox.alerts-replay`: updated. `fanout` requests a release wake per deferred window end after commit (`NotificationTimers.release`), `releaseDeferred(notBefore?)` lets the wake count its own instant, the notification-digest-sweep cron is gone and housekeeping runs release and digests daily as the safety net; `workflows.ts` gained the `NotificationRelease` and `DigestWake` workflows and left fan-out and dispatch unchanged; `emit.ts` only adds `NotificationTimersMemory` to its test layer. The model's free, weakly fair `Release` covers the wake and the daily pass (comments updated, no semantic edit). The quiet-hours replay now asserts the release wake and releases through `releaseDeferred(WINDOW_END)` a minute early. `outbox.alerts` base 88,940 distinct states (105.6 s), seven mutants violate; `outbox.alerts-quiet` base 15,767 (9.2 s), both mutants violate; replay 16 pass. Breaks: the two 206a1d2a rows in the Member Alerts table.
  - Full `bun run verify:formal`: `PASSED: 16 passed, 0 failed, 9 skipped` in 211.6 s, no digest drift. The pre-update run at 206a1d2a passed every model, mutant and replay with digest drift only, so the old pass was on a stale description of the start and release paths, not a bug.
- Sync commit `da81bf38`. Worker-only imports moved to the runtime port. The worker registration and workflow steps retain their behavior.
- The recurring replay imports `deliveryJob` from the runtime entry point introduced in `2cc237af`. The model, mutants, and replay passed with the same delivery operations.
- Alerts sync commit `2cc237af`. Workflow handlers import the same job entries from `@kvitbit/core/runtime`. The alert and quiet-hours models, their mutants, and the replay remain in sync and passed.
- Member Alerts sync commit: `ec19db37` (2026-12-01, ADR-0011 quiet hours: `steps.ts` and `repo.ts` updated (deferred rows, `releaseDeferred`, `findDueDeferred`), modelled by `outbox.alerts-quiet`; `emit.ts` in sync (only `AlertsTestLayer` gained `NotificationSettingsRepoMemory`); `apps/server/src/runtime/workflows.ts` updated (0c4a9ebb): the dispatch workflow accepts `deferred` from claim and ends without touching the row, matching the model's `Claim`. `outbox.alerts` base 88,940 distinct states (156.7 s), seven mutants violate; `outbox.alerts-quiet` base 15,767 distinct states (11.6 s), `send-deferred-early` -> `DeferredNotSentEarly`, `release-no-start` -> temporal; replay 16 pass.)
- Sync commit: `c603068c`. Confirmed recurring delivery and Member Alerts against the current code.
- Sync commit: `4afaaf36` (in sync: `runtime/workflows.ts` webhook activities now turn failures into durable retries and deliver concurrently; no config or fan-out/dispatch change; checks rerun green). Before: `ca5f07fb` (in sync: `runtime/workflows.ts` gained Workspace webhook activities (ADR-0011) after AlertFanout's unchanged `fanout` activity, outside the model's emit/fan-out/claim/dispatch scope; the dispatch workflow is unchanged; `outbox.alerts` base, seven mutants and the 14-case replay rerun green). Before: `8d60f4bc` (in sync: `topics.ts` gained the `carddav.server_unstable` and `carddav.server_damaged` policy rows, which the model's per-topic role targeting already abstracts; `store/memory.ts` and `runtime/workflows.ts` only gained the CardDAV probe paths from the rebase; `outbox.alerts` base, six mutants and the 12-case replay rerun green). Before: `7aa4236d` (in sync: `store/memory.ts` only gained `Collection.overwrite`, which no recurring or delivery path calls; model, mutants and replays rerun green). Before: `fcb0f29` (integration: in sync, `store/memory.ts` only gained the F2 reservation FK checks, and `deliveries/sender.ts` only lost its boundary cast; `deliveries/record.ts` is now a covered file for `isReleased`; base, mutants and replay rerun green). Before: `154383a` (the delivery reconcile; the recurring side is unchanged since `77a5bb7`). Tools: tla2tools 1.7.4, Java 17 (Temurin 17.0.21.1), Bun 1.4.4.
- Runs on 2026-11-24 from the repo root at 154383a plus the verification update, all exit 0:

  | Command | Result |
  |---|---|
  | `bun run verify:formal --only outbox.recurring --only outbox.replay` | 37.9 s. Base passed with 9,281 distinct states (6.4 s). Mutants: `no-occurrence-guard` -> `OneDocumentPerOccurrence`; `no-replay-guard` -> temporal; `start-before-commit` -> `StartedOnlyCommitted`; `no-reconcile-h3` -> temporal; `no-reconcile-lost-start` -> temporal; `no-send-replay-guard` -> `OneDeliveryPerOccurrence`; `skip-occurrence` -> `NextFollowsIssued`; `skip-occurrence-liveness` -> temporal; `claim-fails` -> `FailedOnlyAfterCall`; `record-unknown-as-sent` -> `SentImpliesAccepted`; `give-up-early` -> `FailedOnlyWhenJustified`. Replay: 11 pass. |
  | `bun run verify:formal --wide --only outbox.recurring` | Wide base passed with 195,456 distinct states (227.3 s; 254.1 s with the mutants). |
  | The no-occurrence-guard config with only one of `LockSchedule`, `CasAdvance`, `UniqueLink` on (three TLC runs, first revision) | Each passes every property: any one guard keeps one document per occurrence. |

- `/statechart` paths (first revision; unchanged actions): `no-occurrence-guard`, 4 steps (two runs both issue #1); `no-replay-guard`, 8 steps, a loop where reconcile reruns and each rerun is Skipped; `start-before-commit`, 3 steps; `no-reconcile-h3`, 6 steps, "email claimed (delivery job died)" forever; `no-reconcile-lost-start`, 4 steps, "email queued (no delivery job)" forever.
- Able-to-fail gate on the real code (scratch break, run `bun test ./formal/outbox/outbox.replay.test.ts`, `git checkout` the file, all pass again). Rows marked (77a5bb7) ran against the 12-test harness before the reconcile and were not rerun; their "FINDING H3" and "H3 with the designed J1a reconcile" tests are now the one "H3: ..." test:

  | Break | File | Caught by |
  |---|---|---|
  | Replay guard off: `if (false && Option.isSome(existing))` (77a5bb7) | `modules/recurring/issuance.ts:246` | 4 fail: "DupStart, IssueCommit(replay)...", "CrashWorker after IssueCommit...", "CrashWorker inside SendCommit...", "FINDING H3..." (the rerun is Skipped) |
  | Delivery started inside the transaction: `yield* jobs.start(...)` without `afterCommit` (77a5bb7) | `modules/documents/deliveries/send.ts:242` | 2 fail: "CrashWorker inside SendCommit..." (`started` holds the rolled-back id), "CrashWorker before Hook..." |
  | Reconcile recovery off: `claim` returns `skipped` for a `sending` row (154383a) | `modules/documents/deliveries/steps.ts:79` | 4 fail: "H3: ...", "CrashDelivery(record)...", both "...CrashDelivery(giveup)..." |
  | Reconcile query finds nothing: `findStaleQueuedOrSending` returns `[]` (154383a) | `modules/documents/deliveries/repo.ts` | 5 fail: "CrashWorker before Hook...", "H3: ...", "CrashDelivery(record)...", both "...CrashDelivery(giveup)..." (also all 5 tests of `reconcile.test.ts`) |
  | Reconcile query skips `sending` rows: `whereIn: { status: ["queued"] }` (154383a) | `modules/documents/deliveries/repo.ts` | 4 fail: "H3: ...", "CrashDelivery(record)...", both "...CrashDelivery(giveup)..." |
  | Send guard off: the queued replay (`if (false && run.send === "queued" ...)`) and the pending-only check (`if (run.documentId === null)`) (77a5bb7) | `modules/recurring/issuance.ts:326-332` | 2 fail: "DupStart, IssueCommit(replay), SendCommit(replay)..." (3 delivery rows for the document, want 1), "FINDING H3..." |
  | Advance skips an occurrence: `occurrenceAfter` applied twice (77a5bb7) | `modules/recurring/issuance.ts:305` | 1 fail: "SweepStart, IssueCommit, ..." (the schedule's next occurrence is not 2026-12-23) |
  | `outcome_unknown` recorded as `sent` (77a5bb7) | `modules/documents/deliveries/steps.ts:125` | 1 fail: "Dispatch failures, ..." (the unknown attempt ends `sent` at once) |
  | `claim` marks a queued delivery `failed` without sending (77a5bb7) | `modules/documents/deliveries/steps.ts:73` | 7 fail, including the happy path and every recovery test (run with 11 tests) |
| The advance requests no wake (`requestWake(advanced, ...)` removed) (206a1d2a) | `modules/recurring/issuance.ts:404` | 1 fail: "SweepStart(wake), IssueCommit: ..." (one wake requested, want 2) |
| The sweep decision carries revision 0 (206a1d2a) | `modules/recurring/sweep.ts` `decideDue` | 1 fail: the same test (the sweep's key differs from the wake's) |
| `wakeStatus` never supersedes (revision and occurrence checks removed) (206a1d2a) | `modules/recurring/wakeups.ts:125-126` | 1 fail: the same test (the spent wake checks `Due`) |
| `EmailNotAccepted` recorded `failed` like a rejection (no retry) (77a5bb7) | `modules/documents/deliveries/steps.ts:135` | 3 fail: "Dispatch failures, ..." and both crash-before-giveUp tests (the row is `failed` after the first attempt) |

  The `documents(schedule_id, occurrence)` unique key is a backstop behind the schedule lock and the CAS, so removing it alone changes no replay (the lock serializes the runs). It is covered by the model (`no-occurrence-guard`, and the single-guard runs above) and by the digest check on `record.ts` and `links.ts`.
