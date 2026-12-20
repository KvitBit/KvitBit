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
 *   90-day TTL of notifications, finished alert events and ended System Notices, and the daily
 *   quiet-hours release and digest safety net (`notificationDigestSweep`, ADR-0011)
 * - `addressBookProbe`: daily safety net that (re)starts `AddressBookProbeWorkflow` wakes for BYO
 *   address books due a probe within the next day
 *
 * Probes, quiet-hours releases and digests otherwise run as exact-time workflow wakes started
 * after commit (`AddressBookProbeJobs`, `NotificationTimers`).
 */

import { cronSpecs, cronsLayer } from "@kvitbit/adapters/jobs";
import { exportBlobKey, FxFixings } from "@kvitbit/core";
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
import type { ExportId, InvitationId, WorkspaceId } from "@kvitbit/domain/contract";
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
import { AttachmentInventory, AttachmentInventoryLive } from "../wiring/attachmentInventory";
import { pruneCompletedWorkflow } from "./wakeRetention";
import {
  AddressBookProbeWorkflow,
  DataExportWorkflow,
  DigestWakeWorkflow,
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

const reminderSweep = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const nowMs = yield* Clock.currentTimeMillis;
  const today = pragueDate(nowMs);
  const rows = yield* sql<{ readonly id: WorkspaceId }>`
    SELECT id FROM workspaces WHERE closed_at IS NULL
  `;
  const workspaceIds = Arr.map(rows, (r) => r.id);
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

const reconcileExports = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, cutoffIso: string) {
  // 3. Stale running exports
  const staleExports = yield* sql<{
    readonly id: ExportId;
    readonly workspace_id: WorkspaceId;
  }>`
    SELECT id, workspace_id
    FROM exports
    WHERE status = 'running' AND created_at < ${cutoffIso}::timestamptz
  `;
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
  sql: SqlClient.SqlClient,
  cutoffIso: string,
  nowMs: number,
) {
  // 4. Stale pending invitations
  const staleInvitations = yield* sql<{
    readonly id: InvitationId;
    readonly workspace_id: WorkspaceId;
    readonly send_epoch: number;
    readonly expired: boolean;
  }>`
    SELECT id, workspace_id, send_epoch, expires_at <= ${DateTime.toDateUtc(DateTime.makeUnsafe(nowMs))} AS expired
    FROM invitations
    WHERE status = 'pending'
      AND updated_at < ${cutoffIso}::timestamptz
  `;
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

  yield* reconcileExports(sql, cutoffIso);
  yield* reconcileInvitations(sql, cutoffIso, nowMs);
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
  yield* sql`
    DELETE FROM system_notices
    WHERE ends_at < ${nowIso}::timestamptz - interval '90 days'
  `;

  // 1d. Bank Mail inbound diagnostic logs older than 14 days (ADR-0015)
  yield* sql`
    DELETE FROM bank_mail_inbound_logs
    WHERE received_at < ${nowIso}::timestamptz - interval '14 days'
  `;

  yield* maintainImports(sql);

  // 2. Expired idempotency request_log rows (> 24h)
  yield* sql`
    DELETE FROM request_log WHERE created_at < ${requestLogCutoff}::timestamptz
  `;

  // 3. Expired ALTCHA replay rows
  yield* sql`
    DELETE FROM altcha_replays WHERE expires_at < ${nowIso}::timestamptz
  `;

  // Keep consumed confirmations available while their core request result can still be replayed.
  yield* sql`
    DELETE FROM mcp_confirmations
    WHERE expires_at <= ${nowIso}::timestamptz
      AND (consumed_at IS NULL OR consumed_at <= ${requestLogCutoff}::timestamptz)
  `;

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

  yield* sql`
    INSERT INTO share_view_rollups AS existing (workspace_id, share_link_id, day, views, downloads)
    SELECT workspace_id, share_link_id, (at AT TIME ZONE 'UTC')::date,
      count(*) FILTER (WHERE kind = 'view'), count(*) FILTER (WHERE kind = 'download')
    FROM share_view_events
    WHERE at < ${`${Str.slice(0, 10)(nowIso)}T00:00:00.000Z`}::timestamptz
    GROUP BY 1, 2, 3
    ON CONFLICT (workspace_id, share_link_id, day) DO UPDATE
    SET views = EXCLUDED.views, downloads = EXCLUDED.downloads
    WHERE (existing.views, existing.downloads) IS DISTINCT FROM (EXCLUDED.views, EXCLUDED.downloads)
  `;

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
        const attached = yield* sql`SELECT id FROM attachments WHERE blob_key = ${key} LIMIT 1`;
        if (attached.length === 0) {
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
