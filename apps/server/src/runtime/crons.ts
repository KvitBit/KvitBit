/**
 * Kvitbit's 6 ClusterCrons wired to `@kvitbit/core/runtime` sealed `CoreJobs` and `@kvitbit/adapters/jobs`:
 * - `recurringSweep`: daily safety net, `RecurringIssuance.sweep` starting
 *   `RecurringIssuanceWorkflow` under the wake's key (dedupes against a pending or finished wake)
 * - `reminderSweep`: queries active workspaces from SQL -> `reminderJob.sweepWorkspaces`
 * - `cnbFixing`: daily CNB fixing prefetch via `FxFixings.fixing(today)`
 * - `outboxReconcile`: `deliveryJob.reconcileStaleDeliveries` + `recurringJob.reconcilePendingSends`
 *   + stale `running` exports + stale `pending` invitations + stale Member Alert events and
 *   notification deliveries (ADR-0009)
 * - `housekeeping`: expired rows and orphaned attachments, plus daily share-view rollups, the
 *   90-day TTL of notifications, finished alert events and ended System Notices, the daily
 *   quiet-hours release and digest safety net (`notificationDigestSweep`, ADR-0011), and import
 *   session expiry, purge and restarts (`importSessionSweep`, ADR 0019)
 * - `addressBookProbe`: daily safety net that (re)starts `AddressBookProbeWorkflow` wakes for BYO
 *   address books due a probe within the next day
 *
 * Probes, quiet-hours releases and digests otherwise run as exact-time workflow wakes started
 * after commit (`AddressBookProbeJobs`, `NotificationTimers`).
 */

import { cronSpecs, cronsLayer } from "@kvitbit/adapters/jobs";
import { exportBlobKey, FxFixings, ImportSessionJobs } from "@kvitbit/core";
import { pragueDate } from "@kvitbit/core/engines";
import {
  AddressBookProbe,
  alertJob,
  alertSteps,
  deliveryJob,
  exportJob,
  invitationJob,
  RecurringIssuance,
  recurringJob,
  reminderJob,
  sendDigests,
} from "@kvitbit/core/runtime";
import type { InvitationId, WorkspaceId } from "@kvitbit/domain/contract";
import { BlobStorage } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as MessageStorage from "effect/cluster/MessageStorage";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { loadKvitbitEnv } from "../config-contract";
import { maintainImports } from "../imports/reconciliation";
import { maintainImportSessions } from "../imports/sessions/maintain";
import { type HousekeepingRepo, makeHousekeepingRepo } from "../persistence/repos/housekeeping";
import { AttachmentInventory, AttachmentInventoryLive } from "../wiring/attachmentInventory";
import { ImportSessionWorkflow } from "./importSessionWorkflow";
import { pruneCompletedWorkflow } from "./wakeRetention";
import {
  AddressBookProbeWorkflow,
  DataExportWorkflow,
  DigestWakeWorkflow,
  ImportLeaseExpiryWorkflow,
  MemberInvitationWorkflow,
  NotificationReleaseWorkflow,
  RecurringIssuanceWorkflow,
} from "./workflows";

/** Completed exact-time wake executions past retention (every wake re-checks state, J3a). */
const pruneCompletedWakes = (completedBefore: number) =>
  Effect.all(
    [
      pruneCompletedWorkflow(AddressBookProbeWorkflow, completedBefore),
      pruneCompletedWorkflow(NotificationReleaseWorkflow, completedBefore),
      pruneCompletedWorkflow(DigestWakeWorkflow, completedBefore),
      pruneCompletedWorkflow(RecurringIssuanceWorkflow, completedBefore),
      pruneCompletedWorkflow(ImportLeaseExpiryWorkflow, completedBefore),
      pruneCompletedWorkflow(ImportSessionWorkflow, completedBefore),
    ],
    { concurrency: 1, discard: true },
  );

/** Default staleness threshold for OutboxReconcile (2 minutes, rule J1a). */
const DEFAULT_RECONCILE_STALE_MS = 2 * 60 * 1000;

/** Default retention window for `request_log` rows (24 hours, rule J3a). */
export const DEFAULT_REQUEST_LOG_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Default retention window for completed `ClusterCron` rows (24 hours; max `skipIfOlderThan` is 6 h). */
export const DEFAULT_CLUSTER_CRON_RETENTION_MS = 24 * 60 * 60 * 1000;
const CLUSTER_CRON_PRUNE_BATCH_SIZE = 1000;
const ATTACHMENT_STAGING_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * Retired ClusterCrons whose persisted history housekeeping still prunes. The 30-minute
 * notification digest sweep became exact-time wakes plus housekeeping's daily pass.
 */
const RETIRED_CLUSTER_CRON_NAMES: ReadonlyArray<string> = ["kvitbit/notification-digest-sweep"];

/** Persisted entity types for all Kvitbit ClusterCrons (none use `calculateNextRunFromPrevious`). */
const CLUSTER_CRON_ENTITY_TYPES: ReadonlyArray<string> = Arr.map(
  [...Arr.map(Rec.values(cronSpecs), (spec) => spec.name), ...RETIRED_CLUSTER_CRON_NAMES],
  (name) => `ClusterCron/${name}`,
);

interface CronHandlerOptions {
  readonly staleThresholdMs?: number | undefined;
  readonly requestLogRetentionMs?: number | undefined;
  readonly clusterCronRetentionMs?: number | undefined;
}

const recurringSweep = Effect.gen(function* () {
  const svc = yield* RecurringIssuance;
  const engine = yield* WorkflowEngine.WorkflowEngine;
  yield* svc.sweep((_caller, decision) =>
    RecurringIssuanceWorkflow.execute(
      {
        workspaceId: decision.workspaceId,
        scheduleId: decision.scheduleId,
        occurrence: decision.occurrence,
        revision: decision.revision,
      },
      { discard: true, detached: true },
    ).pipe(Effect.provideService(WorkflowEngine.WorkflowEngine, engine), Effect.asVoid),
  );
});

/**
 * Daily safety net: (re)starts the wake of every book due within the next day, keyed
 * `bookId:probeAttempt:dueAtMs` like the after-commit start, so a running wake is not duplicated
 * and a lost start (or a book in outage before wakes existed) gets one.
 */
const addressBookProbeSweep = Effect.gen(function* () {
  const engine = yield* WorkflowEngine.WorkflowEngine;
  const due = yield* AddressBookProbe.dueProbes();
  yield* Effect.forEach(
    due,
    (wake) =>
      AddressBookProbeWorkflow.execute(wake, { discard: true, detached: true }).pipe(
        Effect.provideService(WorkflowEngine.WorkflowEngine, engine),
      ),
    { concurrency: 1, discard: true },
  );
});

/** Import session upkeep and the daily safety net for its workers (ADR 0019). */
const importSessionSweep = Effect.gen(function* () {
  const jobs = yield* ImportSessionJobs;
  const sql = yield* SqlClient.SqlClient;
  const wakes = yield* maintainImportSessions(sql);
  yield* Effect.forEach(wakes, jobs.start, { concurrency: 1, discard: true });
}).pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterrupts(cause)
      ? Effect.interrupt
      : Effect.logWarning("Housekeeping: import session upkeep failed", cause),
  ),
);

const reminderSweep = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const repo = makeHousekeepingRepo(sql);
  const nowMs = yield* Clock.currentTimeMillis;
  const today = pragueDate(nowMs);
  const workspaceIds = yield* repo.listActiveWorkspaceIds();
  if (workspaceIds.length === 0) return;
  yield* reminderJob.sweepWorkspaces(workspaceIds, today);
});

const cnbFixing = Effect.gen(function* () {
  const fx = yield* FxFixings;
  const nowMs = yield* Clock.currentTimeMillis;
  const today = pragueDate(nowMs);
  yield* fx
    .fixing(today)
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("CnbFixingWarmup: failed to prefetch fixing", { today }, cause),
      ),
    );
});

const reconcileExports = Effect.fnUntraced(function* (repo: HousekeepingRepo, cutoffIso: string) {
  // 3. Stale running exports
  const staleExports = yield* repo.listStaleRunningExports(cutoffIso);
  for (const row of staleExports) {
    const payload = { workspaceId: row.workspace_id, exportId: row.id };
    yield* Effect.gen(function* () {
      const executionId = yield* DataExportWorkflow.executionId(payload);
      const result = yield* DataExportWorkflow.poll(executionId);
      if (Option.isNone(result)) {
        yield* DataExportWorkflow.execute(payload, { discard: true, detached: true });
        return;
      }
      if (result.value._tag === "Suspended") {
        if (result.value.failed === true) yield* DataExportWorkflow.resume(executionId);
        return;
      }
      if (Exit.isSuccess(result.value.exit) && result.value.exit.value === "ready") {
        const blobs = yield* BlobStorage;
        const bytes = yield* blobs.get(exportBlobKey(payload.workspaceId, payload.exportId)).pipe(
          Effect.flatMap(
            Stream.runFold(
              () => 0,
              (size, chunk) => size + chunk.byteLength,
            ),
          ),
          Effect.catchTag("BlobMissing", () => Effect.succeed(null)),
        );
        if (bytes !== null) {
          yield* exportJob.finish(payload.workspaceId, payload.exportId, bytes);
          return;
        }
      }
      yield* exportJob.fail(payload.workspaceId, payload.exportId);
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("OutboxReconcile: stale export start failed", row, cause),
      ),
    );
  }
});

const recoverInvitation = Effect.fnUntraced(function* (payload: {
  readonly workspaceId: WorkspaceId;
  readonly invitationId: InvitationId;
  readonly epoch: number;
}) {
  const recovery = { ...payload, recovery: true };
  const recoveryId = yield* MemberInvitationWorkflow.executionId(recovery);
  const recoveryResult = yield* MemberInvitationWorkflow.poll(recoveryId);
  if (Option.isNone(recoveryResult)) {
    yield* MemberInvitationWorkflow.execute(recovery, { discard: true, detached: true });
  } else if (recoveryResult.value._tag === "Suspended" && recoveryResult.value.failed === true) {
    yield* MemberInvitationWorkflow.resume(recoveryId);
  }
});

const reconcileInvitations = Effect.fnUntraced(function* (
  repo: HousekeepingRepo,
  cutoffIso: string,
  nowMs: number,
) {
  // 4. Stale pending invitations
  const staleInvitations = yield* repo.listStalePendingInvitations(
    cutoffIso,
    DateTime.toDateUtc(DateTime.makeUnsafe(nowMs)),
  );
  for (const inv of staleInvitations) {
    const payload = {
      workspaceId: inv.workspace_id,
      invitationId: inv.id,
      epoch: inv.send_epoch,
    };
    yield* Effect.gen(function* () {
      const executionId = yield* MemberInvitationWorkflow.executionId(payload);
      const result = yield* MemberInvitationWorkflow.poll(executionId);
      if (Option.isNone(result)) {
        yield* MemberInvitationWorkflow.execute(payload, { discard: true, detached: true });
        return;
      }
      if (result.value._tag === "Suspended") {
        if (result.value.failed === true) yield* MemberInvitationWorkflow.resume(executionId);
        return;
      }
      if (inv.expired) {
        yield* invitationJob.expirePending(
          payload.workspaceId,
          payload.invitationId,
          DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
        );
      } else if (Exit.isFailure(result.value.exit)) {
        // A prior completed failure cannot be resumed. The epoch keeps the provider key stable.
        yield* recoverInvitation(payload);
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("OutboxReconcile: stale invitation start failed", inv, cause),
      ),
    );
  }
});

const reconcileOutbox = Effect.fnUntraced(function* (staleThresholdMs: number) {
  const sql = yield* SqlClient.SqlClient;
  const repo = makeHousekeepingRepo(sql);
  const nowMs = yield* Clock.currentTimeMillis;
  const cutoffIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - staleThresholdMs));

  // 1. Stale queued/sending deliveries
  yield* deliveryJob
    .reconcileStaleDeliveries(staleThresholdMs)
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("OutboxReconcile: stale deliveries sweep failed", cause),
      ),
    );

  // 2. Pending recurring auto-sends
  yield* recurringJob
    .reconcilePendingSends(staleThresholdMs)
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("OutboxReconcile: recurring pending sends failed", cause),
      ),
    );

  // 3. Stale alert fan-outs and notification sends (ADR-0009)
  yield* alertJob
    .reconcileStale(staleThresholdMs)
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("OutboxReconcile: stale alerts sweep failed", cause),
      ),
    );

  yield* reconcileExports(repo, cutoffIso);
  yield* reconcileInvitations(repo, cutoffIso, nowMs);
});

const pruneClusterCronHistory = Effect.fnUntraced(function* (completedBefore: number) {
  const storage = yield* MessageStorage.MessageStorage;
  yield* Effect.forEach(
    CLUSTER_CRON_ENTITY_TYPES,
    (entityType) =>
      storage
        .deleteProcessed({
          entityType,
          completedBefore,
          limit: CLUSTER_CRON_PRUNE_BATCH_SIZE,
        })
        .pipe(
          Effect.repeat({ while: (deleted) => deleted >= CLUSTER_CRON_PRUNE_BATCH_SIZE }),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Housekeeping: cluster cron history purge failed", cause).pipe(
                  Effect.annotateLogs({ entityType }),
                ),
          ),
        ),
    { concurrency: 1, discard: true },
  );
});

const logSweepFailure = (step: string) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterrupts(cause)
    ? Effect.interrupt
    : Effect.logWarning(`NotificationDigestSweep: ${step} failed`, cause);

/**
 * Daily safety net under housekeeping (ADR-0011): quiet-hours release, then due digests, which
 * also re-arm every digest user's wake chain. Each step logs its own failure so a failed release
 * never blocks digests.
 */
export const notificationDigestSweep = Effect.gen(function* () {
  yield* alertSteps
    .releaseDeferred()
    .pipe(Effect.asVoid, Effect.catchCause(logSweepFailure("release")));
  yield* sendDigests().pipe(Effect.asVoid, Effect.catchCause(logSweepFailure("digests")));
});

const runHousekeeping = Effect.fnUntraced(function* (
  requestLogRetentionMs: number,
  clusterCronRetentionMs: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const repo = makeHousekeepingRepo(sql);
  const nowMs = yield* Clock.currentTimeMillis;
  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
  const requestLogCutoff = DateTime.formatIso(DateTime.makeUnsafe(nowMs - requestLogRetentionMs));

  // 1. Expired ready & old failed exports (ZIP blobs + rows)
  yield* exportJob.purgeExpired.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logWarning("Housekeeping: export purge failed", cause),
    ),
  );

  // 1b. Notifications and finished alert events past their 90-day TTL (ADR-0009)
  yield* alertJob
    .purgeExpired()
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Housekeeping: notification purge failed", cause),
      ),
    );

  // 1b. Quiet-hours releases and digests a lost wake missed (ADR-0011); logs its own failures
  yield* notificationDigestSweep;

  // 1c. System Notices ended more than 90 days ago (ADR-0009)
  yield* repo.purgeEndedSystemNotices(nowIso);

  // 1d. Bank Mail inbound diagnostic logs older than 14 days (ADR-0015)
  yield* repo.purgeOldBankMailInboundLogs(nowIso);

  yield* maintainImports(sql);
  yield* importSessionSweep;

  // 2. Expired idempotency request_log rows (> 24h)
  yield* repo.purgeExpiredRequestLog(requestLogCutoff);

  // 3. Expired ALTCHA replay rows & expired auth ceremony markers
  yield* repo.purgeExpiredAltchaReplays(nowIso);
  yield* repo.purgeExpiredAuthCeremonies(nowIso);

  // Keep consumed confirmations available while their core request result can still be replayed.
  yield* repo.purgeExpiredMcpConfirmations(nowIso, requestLogCutoff);

  // 3b. 30-day Workspace webhook delivery log & expired MCP sessions / resource events (ADR-0016)
  yield* sql`
    DELETE FROM workspace_webhook_deliveries
    WHERE created_at < ${nowIso}::timestamptz - interval '30 days'
  `;
  yield* sql`
    DELETE FROM mcp_sessions
    WHERE expires_at <= ${nowIso}::timestamptz
       OR (closed_at IS NOT NULL AND closed_at <= ${requestLogCutoff}::timestamptz)
  `;
  yield* sql`
    DELETE FROM mcp_resource_events
    WHERE created_at <= ${requestLogCutoff}::timestamptz
  `;

  yield* repo.rollupShareViewEvents(`${Str.slice(0, 10)(nowIso)}T00:00:00.000Z`);

  // 4. Completed ClusterCron messages & replies past retention (prevents unbounded cluster_* growth)
  yield* pruneClusterCronHistory(nowMs - clusterCronRetentionMs);
  // 4b. Completed exact-time wake executions past the same retention
  yield* pruneCompletedWakes(nowMs - clusterCronRetentionMs).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logWarning("Housekeeping: wake workflow purge failed", cause),
    ),
  );

  const inventory = yield* AttachmentInventory;
  const blobs = yield* BlobStorage;
  yield* inventory.olderThan(nowMs - ATTACHMENT_STAGING_GRACE_MS).pipe(
    Stream.runForEach(
      Effect.fn("removeOrphanedAttachment")(function* (key) {
        if (!(yield* repo.hasAttachmentForBlobKey(key))) {
          yield* blobs
            .delete(key)
            .pipe(
              Effect.catchTag("BlobUnavailable", (error) =>
                Effect.logWarning("Housekeeping: orphaned attachment deletion failed", error),
              ),
            );
        }
      }),
    ),
  );
});

/** Builds the cron handler effects for Cluster and direct tests. */
export const makeCronHandlers = (options: CronHandlerOptions = {}) =>
  ({
    recurringSweep,
    reminderSweep,
    cnbFixing,
    outboxReconcile: reconcileOutbox(options.staleThresholdMs ?? DEFAULT_RECONCILE_STALE_MS),
    housekeeping: runHousekeeping(
      options.requestLogRetentionMs ?? DEFAULT_REQUEST_LOG_RETENTION_MS,
      options.clusterCronRetentionMs ?? DEFAULT_CLUSTER_CRON_RETENTION_MS,
    ),
    addressBookProbe: addressBookProbeSweep,
  }) as const;

const previewSweepLoopLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const env = yield* loadKvitbitEnv.pipe(Effect.orElseSucceed(() => "development" as const));
    if (env !== "preview") return;
    const rawInterval = yield* Config.option(
      Config.Int("KVITBIT_PREVIEW_SWEEP_INTERVAL_SECONDS"),
    ).pipe(Effect.orElseSucceed(() => Option.none<number>()));
    if (Option.isNone(rawInterval) || rawInterval.value < 5 || rawInterval.value > 300) return;

    const handlers = makeCronHandlers();
    const interval = Duration.seconds(rawInterval.value);
    const runSweep = <E, R>(name: string, effect: Effect.Effect<void, E, R>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning(`PreviewSweep(${name}) failed`, cause),
        ),
      );

    yield* Effect.logInfo("Preview sweep loop enabled").pipe(
      Effect.annotateLogs({ intervalSeconds: rawInterval.value }),
    );
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* runSweep("recurringSweep", handlers.recurringSweep);
        yield* runSweep("reminderSweep", handlers.reminderSweep);
        yield* runSweep("outboxReconcile", handlers.outboxReconcile);
      }).pipe(Effect.repeat(Schedule.spaced(interval))),
    );
  }),
);

/** Live ClusterCrons layer with production defaults (plus optional preview fast-sweep loop). */
export const CronsLive = Layer.mergeAll(cronsLayer(makeCronHandlers()), previewSweepLoopLive).pipe(
  Layer.provide(AttachmentInventoryLive),
);
