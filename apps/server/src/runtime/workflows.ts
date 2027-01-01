/**
 * Effect Cluster Workflows for Kvitbit (core-ports.md 7.2, board #894/#908):
 * - `DocumentDeliveryWorkflow`: claim -> dispatch (with retry on `DeliveryRetry`) -> giveUp
 * - `AlertFanoutWorkflow`: fan-out -> one retried activity per matching Workspace webhook
 * - `RecurringIssuanceWorkflow`: one exact-time wake per (occurrence, revision); durable sleep to
 *   the due instant, `recurringJob.check`, then `recurringJob.run` (./recurringWake.ts)
 * - `DataExportWorkflow`: build ZIP (reporting CSVs + full workspace tables + attachments/PDFs)
 *   -> upload to `BlobStorage` -> `exportJob.finish` / `exportJob.fail`
 * - `AddressBookProbeWorkflow`: sleeps until a BYO book's `nextProbeAt`, then
 *   `AddressBookProbe.probeBook` for that attempt (handler layer `addressBookProbeLayer`)
 * - `NotificationReleaseWorkflow`: sleeps until a quiet window ends, then
 *   `alertSteps.releaseDeferred` (ADR-0011)
 * - `DigestWakeWorkflow`: sleeps until a user's digest slot, then `runDigestWake` (ADR-0011)
 * - `ImportLeaseExpiryWorkflow`: sleeps until an import attempt's lease, then fences it if the
 *   worker stopped renewing it, or arms the next wake at the renewed lease
 * - `MemberInvitationWorkflow`: `invitationJob.getPending` -> E04 invitation email ->
 *   `DurableClock.sleep` until expiry -> `invitationJob.expirePending`
 *
 * Every core step runs through `@kvitbit/core/runtime`'s sealed `CoreJobs` entry points — zero caller
 * forging.
 */

import { renderEmail } from "@kvitbit/adapters/templates/email";
import {
  exportBlobKey,
  InvitationTokens,
  UserDirectory,
  WorkspacesRepo,
  wakeKey,
} from "@kvitbit/core";
import {
  AddressBookProbe,
  alertJob,
  alertSteps,
  deliveryJob,
  exportJob,
  invitationJob,
  runDigestWake,
  webhookJob,
} from "@kvitbit/core/runtime";
import {
  AlertEventId,
  DeliveryId,
  type DocumentId,
  type Documents,
  ExportId,
  InvitationId,
  IsoDate,
  NotificationDeliveryId,
  NotificationDeliveryStatus,
  ScheduleId,
  UserId,
  WebhookId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { BlobKey, BlobStorage, EmailSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as Activity from "effect/workflow/Activity";
import * as DurableClock from "effect/workflow/DurableClock";
import * as Workflow from "effect/workflow/Workflow";
import { loadValidatedAppOrigin } from "../config-contract";
import { checkImportLease, ImportLeaseWakeups } from "../imports/reconciliation";
import { archivePages } from "../persistence/repos/reportArchivePages";
import { RecurringOutcome, runWake } from "./recurringWake";
import { retryWakeStep, sleepUntil } from "./sleepUntil";
import { workspaceLocale } from "./workspaceLocale";
import { MAX_ZIP_BYTES, streamZip, type ZipEntry } from "./zip";

// 1. Workflow definitions ---------------------------------------------------------------------

const DeliveryOutcome = Schema.Literals(["sent", "failed", "skipped"]);
type DeliveryOutcome = typeof DeliveryOutcome.Type;

export const DocumentDeliveryWorkflow = Workflow.make("kvitbit/DocumentDelivery", {
  payload: {
    workspaceId: WorkspaceId,
    deliveryId: DeliveryId,
    /** 0 for initial start (key = deliveryId); >0 for J1a reconcile re-execution after a finished run. */
    attempt: Schema.optional(Schema.Int),
  },
  idempotencyKey: ({ deliveryId, attempt }) =>
    attempt !== undefined && attempt > 0 ? `${deliveryId}:reconcile:${attempt}` : deliveryId,
  success: DeliveryOutcome,
});

const FanoutFailed = Schema.TaggedStruct("FanoutFailed", { reason: Schema.String });

/**
 * Member Alert fan-out (ADR-0009); keyed like `DocumentDelivery` for J1a re-executions. A
 * failed `fanout` suspends the execution with the row still pending, so `AlertJobs.startFanout`
 * (OutboxReconcile) resumes it. The webhook activities after it run once the row is
 * `fanned_out`, which nothing resumes, so they never fail: errors become durable retries.
 */
export const AlertFanoutWorkflow = Workflow.make("kvitbit/AlertFanout", {
  payload: {
    workspaceId: WorkspaceId,
    alertEventId: AlertEventId,
    attempt: Schema.optional(Schema.Int),
  },
  idempotencyKey: ({ alertEventId, attempt }) =>
    attempt !== undefined && attempt > 0 ? `${alertEventId}:reconcile:${attempt}` : alertEventId,
  success: Schema.Literals(["pending", "fanning_out", "fanned_out", "failed"]),
  error: FanoutFailed,
}).annotate(Workflow.SuspendOnFailure, true);

/** One external Member Alert send (ADR-0009), with the J3 re-check in `claim`. */
export const NotificationDispatchWorkflow = Workflow.make("kvitbit/NotificationDispatch", {
  payload: {
    workspaceId: WorkspaceId,
    deliveryId: NotificationDeliveryId,
    attempt: Schema.optional(Schema.Int),
  },
  idempotencyKey: ({ deliveryId, attempt }) =>
    attempt !== undefined && attempt > 0 ? `${deliveryId}:reconcile:${attempt}` : deliveryId,
  success: DeliveryOutcome,
});

/** Keyed per schedule revision (`wakeKey`): pauses, resumes, edits and advances each get a new key. */
export const RecurringIssuanceWorkflow = Workflow.make("kvitbit/RecurringIssuance", {
  payload: {
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    occurrence: IsoDate,
    revision: Schema.Finite,
  },
  idempotencyKey: wakeKey,
  success: RecurringOutcome,
});

const AddressBookProbeOutcome = Schema.Literals(["applied", "stale"]);

/**
 * One wake per scheduled probe. `dueAt` (the row's `nextProbeAt`) is part of the key: an edit
 * resets `probeAttempt` to 0, so `bookId:probeAttempt` alone recurs after a completed run.
 */
export const AddressBookProbeWorkflow = Workflow.make("kvitbit/AddressBookProbe", {
  payload: {
    workspaceId: WorkspaceId,
    bookId: Schema.String,
    probeAttempt: Schema.Int,
    dueAt: Schema.String,
  },
  idempotencyKey: ({ bookId, probeAttempt, dueAt }) =>
    `${bookId}:${probeAttempt}:${Date.parse(dueAt)}`,
  success: AddressBookProbeOutcome,
});

/** One quiet-hours release per window end; recipients whose windows end together share it. */
export const NotificationReleaseWorkflow = Workflow.make("kvitbit/NotificationRelease", {
  payload: { deliverAfter: Schema.String },
  idempotencyKey: ({ deliverAfter }) => `release:${Date.parse(deliverAfter)}`,
  success: Schema.Int,
});

const DigestWakeOutcome = Schema.Literals(["sent", "skipped", "stale"]);

/** One digest wake per user, kind and slot; each run arms the next slot. */
export const DigestWakeWorkflow = Workflow.make("kvitbit/DigestWake", {
  payload: {
    userId: UserId,
    kind: Schema.Literals(["daily", "weekly"]),
    slot: Schema.String,
  },
  idempotencyKey: ({ userId, kind, slot }) => `digest:${userId}:${kind}:${Date.parse(slot)}`,
  success: DigestWakeOutcome,
});

const ImportLeaseOutcome = Schema.Literals(["expired", "settled", "rescheduled"]);

/**
 * One wake per (attempt, lease deadline). A worker renewing its lease moves the deadline, so the
 * wake that finds a live lease arms a new key instead of polling.
 */
export const ImportLeaseExpiryWorkflow = Workflow.make("kvitbit/ImportLeaseExpiry", {
  payload: {
    workspaceId: WorkspaceId,
    attemptId: Schema.String,
    dueAt: Schema.String,
  },
  idempotencyKey: ({ attemptId, dueAt }) => `import-lease:${attemptId}:${Date.parse(dueAt)}`,
  success: ImportLeaseOutcome,
});

const ImportLeaseCheckSchema = Schema.Union([
  Schema.TaggedStruct("Settled", {}),
  Schema.TaggedStruct("Expired", {}),
  Schema.TaggedStruct("Active", { dueAt: Schema.String, remainingMs: Schema.Int }),
]);

const DataExportOutcome = Schema.Literals(["ready", "failed"]);

export const DataExportWorkflow = Workflow.make("kvitbit/DataExport", {
  payload: {
    workspaceId: WorkspaceId,
    exportId: ExportId,
  },
  idempotencyKey: ({ exportId }) => exportId,
  success: DataExportOutcome,
}).annotate(Workflow.SuspendOnFailure, true);

const InvitationOutcome = Schema.Literals(["sent_and_checked", "skipped"]);

export const MemberInvitationWorkflow = Workflow.make("kvitbit/MemberInvitation", {
  payload: {
    workspaceId: WorkspaceId,
    invitationId: InvitationId,
    epoch: Schema.Int,
    recovery: Schema.optional(Schema.Boolean),
  },
  idempotencyKey: ({ invitationId, epoch, recovery }) =>
    recovery === true ? `${invitationId}:${epoch}:reconcile` : `${invitationId}:${epoch}`,
  success: InvitationOutcome,
}).annotate(Workflow.SuspendOnFailure, true);

// 2. Options & retry policies -----------------------------------------------------------------

interface WorkflowHandlerOptions {
  /** Public origin for invitation links, e.g. `https://kvitbit.com`. */
  readonly appOrigin?: string | undefined;
  /** Retry policy for `DocumentDelivery` dispatch on `DeliveryRetry`. */
  readonly deliveryRetrySchedule?: Schedule.Schedule<unknown, unknown> | undefined;
  /** Override sleep duration for `MemberInvitation` expiry (tests). */
  readonly invitationExpiryDuration?: Duration.Input | undefined;
}

const DELIVERY_RETRY_WINDOW_MS = Duration.toMillis(Duration.hours(24));

/**
 * Default delivery retry policy (core-ports 7.2): exponential from 30 s, capped at 1 h,
 * up to 24 h total elapsed time.
 */
export const DEFAULT_DELIVERY_RETRY_SCHEDULE = Schedule.exponential(Duration.seconds(30)).pipe(
  Schedule.modifyDelay(({ duration }) =>
    duration.pipe(Duration.min(Duration.hours(1)), Effect.succeed),
  ),
  Schedule.while(
    ({ elapsed, duration }) => elapsed + Duration.toMillis(duration) <= DELIVERY_RETRY_WINDOW_MS,
  ),
);

// 3. CSV + ZIP helpers for DataExport ---------------------------------------------------------

type CsvRow = Readonly<Record<string, string | null>>;

const CSV_SPECIAL = /[",\r\n]/;
const TRAILING_SLASHES = /\/+$/;
const UNSAFE_DOCUMENT_NUMBER_CHARACTERS = /[^\p{L}\p{N}._-]+/gu;

const csvEscape = (value: string | null | undefined): string => {
  if (value === null || value === undefined) return "";
  if (CSV_SPECIAL.test(value)) {
    return `"${Str.replace(/"/g, '""')(value)}"`;
  }
  return value;
};

const csvEncoder = new TextEncoder();
const csvLine = (fields: ReadonlyArray<string | null | undefined>) =>
  csvEncoder.encode(`${Arr.join(Arr.map(fields, csvEscape), ",")}\r\n`);

// Personal and health data: archived only when the export's starter held `taxProfile.export`.
const TAX_PROFILE_TABLE = "workspace_tax_profiles";

// Workspace-owned data only. Auth secrets, request replays, webhook secrets/logs, MCP sessions, and global cache rows are operational data.
export const EXPORT_TABLES = [
  "workspaces",
  "workspace_slug_aliases",
  "issuing_entities",
  "tax_regime_periods",
  TAX_PROFILE_TABLE,
  "memberships",
  "invitations",
  "bank_accounts",
  "numbering_series",
  "numbering_counters",
  "number_reservations",
  "contacts",
  "contact_preferred_series",
  "price_list_items",
  "documents",
  "document_lines",
  "document_relations",
  "payments",
  "bank_movements",
  "deliveries",
  "share_links",
  "share_view_events",
  "share_view_rollups",
  "expenses",
  "attachments",
  "templates",
  "template_lines",
  "schedules",
  "schedule_runs",
  "audit_entries",
  "exports",
] as const;

const isTerminalDelivery = (status: string): status is DeliveryOutcome =>
  status === "sent" || status === "failed" || status === "skipped";

const settledOrFailed = (status: string): DeliveryOutcome =>
  isTerminalDelivery(status) ? status : "failed";

/**
 * Builds an `Activity.retry` predicate that sleeps on durable timers `${timerPrefix}-<n>`.
 * Rebuilds identical timer names and delays when the workflow resumes.
 */
const makeDurableRetry = Effect.fnUntraced(function* <Failure>(
  retrySchedule: Schedule.Schedule<unknown, unknown>,
  timerPrefix: string,
) {
  const nextRetry = yield* Schedule.toStep(retrySchedule);
  let scheduledElapsed = 0;
  let retryNumber = 0;
  return Effect.fn("retryDurably")(function* (failure: Failure) {
    const retry = yield* nextRetry(scheduledElapsed, failure).pipe(
      Effect.catchIf(Cause.isDone, (done) =>
        Effect.logDebug(`${timerPrefix}: retry schedule exhausted`, done).pipe(Effect.as(null)),
      ),
    );
    if (retry === null) return false;
    const [, duration] = retry;
    scheduledElapsed += Duration.toMillis(duration);
    retryNumber += 1;
    yield* DurableClock.sleep({
      name: `${timerPrefix}-${retryNumber}`,
      duration,
      inMemoryThreshold: Duration.zero,
    });
    return true;
  });
});

// 4. Workflow handler layers ------------------------------------------------------------------

const DeliveryRetryError = Schema.TaggedStruct("DeliveryRetry", {
  deliveryId: DeliveryId,
  cause: Schema.Literals(["not_accepted", "outcome_unknown", "retry_window_closed"]),
});

const documentDeliveryLayer = (retrySchedule: Schedule.Schedule<unknown, unknown>) =>
  DocumentDeliveryWorkflow.toLayer(
    Effect.fn("handleDocumentDelivery")(function* ({ workspaceId, deliveryId }) {
      const claimed = yield* Activity.make({
        name: "claim",
        success: Schema.Struct({
          status: Schema.Literals(["queued", "sending", "sent", "failed", "skipped"]),
          deadline: Schema.Finite,
        }),
        execute: Effect.gen(function* () {
          const status = yield* deliveryJob.claim(workspaceId, deliveryId).pipe(Effect.orDie);
          if (isTerminalDelivery(status)) return { status, deadline: 0 };

          const sql = yield* SqlClient.SqlClient;
          const now = yield* Clock.currentTimeMillis;
          const [timing] = yield* sql<{ readonly started_ms: number }>`
          UPDATE deliveries
          SET workflow_started_at = COALESCE(workflow_started_at, ${DateTime.toDateUtc(DateTime.makeUnsafe(now))})
          WHERE workspace_id = ${workspaceId} AND id = ${deliveryId}
          RETURNING EXTRACT(EPOCH FROM workflow_started_at)::double precision * 1000 AS started_ms
        `.pipe(Effect.orDie);
          return { status, deadline: (timing?.started_ms ?? now) + DELIVERY_RETRY_WINDOW_MS };
        }),
      });

      if (isTerminalDelivery(claimed.status)) return claimed.status;

      const retryDispatch = yield* makeDurableRetry<typeof DeliveryRetryError.Type>(
        retrySchedule,
        "dispatch-retry",
      );
      const dispatchResult = yield* Activity.make({
        name: "dispatch",
        success: Schema.Literals(["queued", "sending", "sent", "failed", "skipped"]),
        error: DeliveryRetryError,
        execute: Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (now >= claimed.deadline) {
            return yield* Effect.fail({
              _tag: "DeliveryRetry" as const,
              deliveryId,
              cause: "retry_window_closed" as const,
            });
          }
          return yield* deliveryJob
            .dispatch(workspaceId, deliveryId)
            .pipe(Effect.catchIf((err) => err._tag !== "DeliveryRetry", Effect.die));
        }),
      }).pipe(
        Activity.retry({
          while: (failure) =>
            failure.cause === "retry_window_closed"
              ? Effect.succeed(false)
              : retryDispatch(failure),
        }),
        Effect.result,
      );

      if (dispatchResult._tag === "Success") {
        return settledOrFailed(dispatchResult.success);
      }

      const gaveUp = yield* Activity.make({
        name: "give-up",
        success: Schema.Literals(["queued", "sending", "sent", "failed", "skipped"]),
        execute: deliveryJob
          .giveUp(workspaceId, deliveryId, "retries_exhausted")
          .pipe(Effect.orDie),
      });
      return settledOrFailed(gaveUp);
    }),
  );

const ALERT_STATUS = Schema.Literals(["pending", "fanning_out", "fanned_out", "failed"]);

const WebhookAttempt = Schema.Literals(["delivered", "rejected", "skipped", "retry"]);
type WebhookAttempt = typeof WebhookAttempt.Type;

// Store outages and unexpected defects retry on the delivery schedule like a non-2xx; the
// cause is logged so a persistent failure stays visible.
const recoverLogged =
  <B>(message: string, fallback: B) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.catchCause(effect, (cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logWarning(message, cause).pipe(Effect.as(fallback)),
    );

/** Matching webhook ids, retried durably; `[]` once retries are exhausted. */
const webhookTargetsDurably = Effect.fn("webhookTargetsDurably")(function* (
  retrySchedule: Schedule.Schedule<unknown, unknown>,
  workspaceId: WorkspaceId,
  alertEventId: AlertEventId,
) {
  const retryTargets = yield* makeDurableRetry<null>(retrySchedule, "webhook-targets-retry");
  let attempt = 0;
  let targets: ReadonlyArray<WebhookId> | null = null;
  do {
    targets = yield* Activity.make({
      name: `webhook-targets-${attempt}`,
      success: WebhookId.pipe(Schema.Array, Schema.NullOr),
      execute: webhookJob
        .targets(workspaceId, alertEventId)
        .pipe(recoverLogged("Webhook target lookup failed; retrying", null)),
    });
    attempt += 1;
  } while (targets === null && (yield* retryTargets(null)));
  return targets ?? [];
});

/**
 * One durable activity per webhook attempt (ADR-0011). AlertFanout suspends on a failed
 * activity, so a retryable outcome is returned as `retry` and the loop waits on the delivery
 * schedule; a refused address is final. Exhausted retries leave `last_error` set.
 */
const deliverWebhookDurably = Effect.fn("deliverWebhookDurably")(function* (
  retrySchedule: Schedule.Schedule<unknown, unknown>,
  workspaceId: WorkspaceId,
  alertEventId: AlertEventId,
  webhookId: WebhookId,
) {
  const retryDelivery = yield* makeDurableRetry<WebhookAttempt>(
    retrySchedule,
    `webhook-retry-${webhookId}`,
  );
  let attempt = 0;
  let outcome: WebhookAttempt = "retry";
  do {
    outcome = yield* Activity.make({
      name: `webhook-${webhookId}-${attempt}`,
      success: WebhookAttempt,
      execute: webhookJob
        .deliver(workspaceId, alertEventId, webhookId, attempt + 1)
        .pipe(recoverLogged("Webhook delivery failed; retrying", "retry" as const)),
    });
    attempt += 1;
  } while (outcome === "retry" && (yield* retryDelivery(outcome)));
  return outcome;
});

const alertFanoutLayer = (retrySchedule: Schedule.Schedule<unknown, unknown>) =>
  AlertFanoutWorkflow.toLayer(
    Effect.fn("handleAlertFanout")(function* ({ workspaceId, alertEventId }) {
      const status = yield* Activity.make({
        name: "fanout",
        success: ALERT_STATUS,
        error: FanoutFailed,
        execute: alertJob
          .fanout(workspaceId, alertEventId)
          .pipe(Effect.mapError((e) => ({ _tag: "FanoutFailed" as const, reason: e._tag }))),
      }).pipe(Activity.retry({ times: 3 }));
      if (status !== "fanned_out") return status;
      const targets = yield* webhookTargetsDurably(retrySchedule, workspaceId, alertEventId);
      // Concurrent, so one failing endpoint does not hold back the others' copies.
      yield* Effect.forEach(
        targets,
        (webhookId) => deliverWebhookDurably(retrySchedule, workspaceId, alertEventId, webhookId),
        { concurrency: "unbounded", discard: true },
      );
      return status;
    }),
  );

const NotificationRetryError = Schema.TaggedStruct("NotificationRetry", {
  deliveryId: NotificationDeliveryId,
  cause: Schema.Literals(["not_accepted", "outcome_unknown"]),
});

const notificationDispatchLayer = (retrySchedule: Schedule.Schedule<unknown, unknown>) =>
  NotificationDispatchWorkflow.toLayer(
    Effect.fn("handleNotificationDispatch")(function* ({ workspaceId, deliveryId }) {
      const claimed = yield* Activity.make({
        name: "claim",
        success: NotificationDeliveryStatus,
        execute: alertJob.claim(workspaceId, deliveryId).pipe(Effect.orDie),
      });
      if (isTerminalDelivery(claimed)) return claimed;
      // Never started for a deferred row (releaseDeferred starts it once queued); stop if it is.
      if (claimed === "deferred") return "skipped";
      const retryDispatch = yield* makeDurableRetry<typeof NotificationRetryError.Type>(
        retrySchedule,
        "notification-retry",
      );
      const dispatched = yield* Activity.make({
        name: "dispatch",
        success: NotificationDeliveryStatus,
        error: NotificationRetryError,
        execute: alertJob
          .dispatch(workspaceId, deliveryId)
          .pipe(Effect.catchIf((err) => err._tag !== "NotificationRetry", Effect.die)),
      }).pipe(
        Activity.retry({
          while: retryDispatch,
        }),
        Effect.result,
      );
      if (dispatched._tag === "Success") {
        return settledOrFailed(dispatched.success);
      }
      const gaveUp = yield* Activity.make({
        name: "give-up",
        success: NotificationDeliveryStatus,
        execute: alertJob.giveUp(workspaceId, deliveryId).pipe(Effect.orDie),
      });
      return settledOrFailed(gaveUp);
    }),
  );

const recurringIssuanceLayer = () => RecurringIssuanceWorkflow.toLayer(runWake);

/** Probe handler; the address-book services come from the composition root. */
export const addressBookProbeLayer = AddressBookProbeWorkflow.toLayer(
  Effect.fn("handleAddressBookProbe")(function* ({ workspaceId, bookId, probeAttempt, dueAt }) {
    yield* sleepUntil("probe-due", Date.parse(dueAt));
    return yield* Activity.make({
      name: "probe",
      success: AddressBookProbeOutcome,
      execute: AddressBookProbe.probeBook(workspaceId, bookId, probeAttempt, dueAt).pipe(
        Effect.map((outcome) => (outcome._tag === "Applied" ? "applied" : "stale")),
        retryWakeStep,
        Effect.orDie,
      ),
    });
  }),
);

/** Releases every deferred row due by the window end (passed so a slightly early wake counts). */
export const notificationReleaseLayer = NotificationReleaseWorkflow.toLayer(
  Effect.fn("handleNotificationRelease")(function* ({ deliverAfter }) {
    yield* sleepUntil("release-due", Date.parse(deliverAfter));
    return yield* Activity.make({
      name: "release",
      success: Schema.Int,
      execute: alertSteps
        .releaseDeferred(deliverAfter)
        .pipe(Effect.map(Arr.length), retryWakeStep, Effect.orDie),
    });
  }),
);

export const digestWakeLayer = DigestWakeWorkflow.toLayer(
  Effect.fn("handleDigestWake")(function* (wake) {
    yield* sleepUntil("digest-due", Date.parse(wake.slot));
    return yield* Activity.make({
      name: "digest",
      success: DigestWakeOutcome,
      execute: runDigestWake(wake).pipe(retryWakeStep, Effect.orDie),
    });
  }),
);

/**
 * Fences an attempt whose lease lapsed. A renewed lease arms a new wake key; an early wake with
 * an unchanged deadline (DB clock trailing worker clock) sleeps again inside the same execution.
 */
export const importLeaseExpiryLayer = ImportLeaseExpiryWorkflow.toLayer(
  Effect.fn("handleImportLeaseExpiry")(function* ({ workspaceId, attemptId, dueAt }) {
    const initialDueMs = Date.parse(dueAt);
    yield* sleepUntil("lease/0", initialDueMs);
    const sql = yield* SqlClient.SqlClient;
    for (let round = 0; ; round += 1) {
      const check = yield* Activity.make({
        name: `check/${round}`,
        success: ImportLeaseCheckSchema,
        execute: retryWakeStep(checkImportLease(sql, workspaceId, attemptId)).pipe(Effect.orDie),
      });
      if (check._tag !== "Active") {
        return check._tag === "Expired" ? ("expired" as const) : ("settled" as const);
      }
      if (Date.parse(check.dueAt) !== initialDueMs) {
        const wakeups = yield* ImportLeaseWakeups;
        yield* wakeups.schedule({ workspaceId, attemptId, dueAt: check.dueAt });
        return "rescheduled" as const;
      }
      // Unchanged deadline means the database clock is still behind the wake; sleep again in place.
      yield* DurableClock.sleep({
        name: `skew/${round + 1}`,
        duration: Duration.millis(Math.max(1_000, check.remainingMs)),
        inMemoryThreshold: Duration.zero,
      });
    }
  }),
);

const getReportingFiles = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  workspaceId: WorkspaceId,
) {
  const wsRows = yield* sql<{ readonly default_language: string }>`
    SELECT default_language FROM workspaces WHERE id = ${workspaceId}
  `;
  const locale = workspaceLocale(wsRows[0]?.default_language);

  return yield* exportJob.reportingFiles(workspaceId, locale, (table, read) =>
    archivePages(sql, workspaceId, table, sql`id`, (rows) => read(Arr.map(rows, ({ id }) => id))),
  );
});

const includesTaxProfile = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  workspaceId: WorkspaceId,
  exportId: ExportId,
) {
  const rows = yield* sql<{ readonly includes_tax_profile: boolean }>`
    SELECT includes_tax_profile FROM exports WHERE workspace_id = ${workspaceId} AND id = ${exportId}
  `;
  return rows[0]?.includes_tax_profile === true;
});

const tableCsvFiles = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  workspaceId: WorkspaceId,
  withTaxProfile: boolean,
) {
  const tableColumns = yield* sql<{
    readonly table_name: string;
    readonly headers: ReadonlyArray<string>;
  }>`
    SELECT table_name, array_agg(column_name::text ORDER BY ordinal_position) AS headers
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ANY(${[...EXPORT_TABLES]}::text[])
    GROUP BY table_name
  `;
  const headersByTable = new Map(
    Arr.map(tableColumns, ({ table_name, headers }) => [table_name, headers]),
  );
  const entries: Array<ZipEntry<unknown, Documents>> = [];
  for (const table of EXPORT_TABLES) {
    if (table === TAX_PROFILE_TABLE && !withTaxProfile) continue;
    const workspaceColumn = table === "workspaces" ? "id" : "workspace_id";
    const headers = headersByTable.get(table);
    if (headers === undefined) {
      return yield* Effect.die(new Error(`Missing export table permissions: ${table}`));
    }
    // Text at the PostgreSQL boundary keeps decimals exact and avoids unregistered enum array types.
    const rows = sql.unsafe<{ readonly data: CsvRow }>(
      `SELECT (SELECT jsonb_object_agg(key, value) FROM jsonb_each_text(to_jsonb(source_row))) AS data
       FROM ${table} AS source_row
       WHERE ${workspaceColumn} = $1
       ORDER BY data`,
      [workspaceId],
    ).stream;
    entries.push({
      name: `tables/${table}.csv`,
      bytes: Stream.concat(
        Stream.succeed(csvLine(headers)),
        rows.pipe(Stream.map(({ data }) => csvLine(Arr.map(headers, (name) => data[name])))),
      ),
    });
  }
  return entries;
});

const archiveAttachments = (
  sql: SqlClient.SqlClient,
  blobs: BlobStorage["Service"],
  workspaceId: WorkspaceId,
) =>
  // Fetch entry names in pages and release the SQL connection before opening a blob or PDF.
  archivePages(
    sql,
    workspaceId,
    "attachments",
    sql`id, file_name, blob_key`,
    Effect.succeed<
      ReadonlyArray<{
        readonly id: string;
        readonly file_name: string | null;
        readonly blob_key: string;
      }>
    >,
    sql`expense_id is not null`,
  ).pipe(
    Stream.flattenIterable,
    Stream.map((att) => {
      const safeName = Str.replace(/[/\\]/g, "_")(att.file_name || "attachment");
      return {
        name: `attachments/${att.id}-${safeName}`,
        bytes: Stream.unwrap(blobs.get(BlobKey.make(att.blob_key))),
      };
    }),
  );

const archivePdfs = (sql: SqlClient.SqlClient, workspaceId: WorkspaceId, exportId: ExportId) =>
  archivePages(
    sql,
    workspaceId,
    "documents",
    sql`id, number`,
    Effect.succeed<
      ReadonlyArray<{
        readonly id: DocumentId;
        readonly number: string | null;
      }>
    >,
  ).pipe(
    Stream.flattenIterable,
    Stream.map((doc) => {
      const number =
        doc.number === null
          ? "draft"
          : Str.replace(UNSAFE_DOCUMENT_NUMBER_CHARACTERS, "-")(doc.number);
      const pdf = exportJob.documentPdf(workspaceId, exportId, doc.id);
      return {
        name: `pdfs/${number}-${doc.id}.pdf`,
        bytes: pdf.pipe(
          Effect.map((file) => file.bytes),
          Stream.unwrap,
        ),
      };
    }),
  );

const buildExport = Effect.fnUntraced(function* (workspaceId: WorkspaceId, exportId: ExportId) {
  const sql = yield* SqlClient.SqlClient;
  const blobs = yield* BlobStorage;
  const reportingFiles = yield* getReportingFiles(sql, workspaceId);
  const entries: Array<ZipEntry<unknown, Documents>> = Arr.map(
    reportingFiles,
    ({ name, bytes }) => ({ name, bytes }),
  );
  const withTaxProfile = yield* includesTaxProfile(sql, workspaceId, exportId);
  entries.push(...(yield* tableCsvFiles(sql, workspaceId, withTaxProfile)));
  const attachments = archiveAttachments(sql, blobs, workspaceId);
  const pdfs = archivePdfs(sql, workspaceId, exportId);
  const services = yield* Effect.context<Documents>();
  const archiveEntries = Stream.fromIterable(entries).pipe(
    Stream.concat(attachments),
    Stream.concat(pdfs),
  );
  const archive = streamZip(archiveEntries).pipe(Stream.provideContext(services), Stream.orDie);
  const blobKey = exportBlobKey(workspaceId, exportId);
  const stored = yield* blobs.put(blobKey, archive, {
    contentType: "application/zip",
    maxBytes: MAX_ZIP_BYTES,
  });

  return { sizeBytes: stored.bytes };
});

const dataExportLayer = () =>
  DataExportWorkflow.toLayer(
    Effect.fn("handleDataExport")(function* ({ workspaceId, exportId }) {
      const buildOutcome = yield* Activity.make({
        name: "build",
        success: Schema.Struct({ sizeBytes: Schema.Int }),
        error: Schema.Struct({ reason: Schema.String }),
        execute: buildExport(workspaceId, exportId).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.fail({ reason: String(Cause.squash(cause)) }),
          ),
        ),
      }).pipe(Effect.result);

      if (buildOutcome._tag === "Failure") {
        yield* Activity.make({
          name: "fail",
          execute: exportJob.fail(workspaceId, exportId).pipe(Effect.asVoid, Effect.orDie),
        });
        return "failed" as const;
      }

      yield* Activity.make({
        name: "finish",
        execute: exportJob
          .finish(workspaceId, exportId, buildOutcome.success.sizeBytes)
          .pipe(Effect.asVoid, Effect.orDie),
      });
      return "ready" as const;
    }),
  );

const memberInvitationLayer = (
  normalizedOrigin: string,
  expiryDuration: Duration.Input | undefined,
) =>
  MemberInvitationWorkflow.toLayer(
    Effect.fn("handleMemberInvitation")(function* ({ workspaceId, invitationId, epoch }) {
      const sent = yield* Activity.make({
        name: "send",
        success: Schema.Struct({
          sent: Schema.Boolean,
          sleepMillis: Schema.Int,
        }),
        execute: Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
          const pending = yield* invitationJob.getPending(workspaceId, invitationId, nowIso);
          if (pending === null) {
            // An invitation can expire while a send is waiting for recovery.
            yield* invitationJob.expirePending(workspaceId, invitationId, nowIso);
            return { sent: false, sleepMillis: 0 };
          }
          if (pending.sendEpoch !== epoch) {
            return { sent: false, sleepMillis: 0 };
          }

          const workspacesRepo = yield* WorkspacesRepo;
          const users = yield* UserDirectory;
          const tokens = yield* InvitationTokens;
          const emailSender = yield* EmailSender;

          const ws = yield* workspacesRepo.getWorkspace(workspaceId);
          const inviterList = yield* users.lookup([pending.invitedBy]);
          const inviterName = inviterList[0]?.name ?? ws.issuingEntity.name;
          const rawToken = yield* tokens.token(invitationId, epoch);
          const inviteUrl = `${normalizedOrigin}/invite/${rawToken}`;

          const expiresMs = Date.parse(pending.expiresAt);
          const remainingMs = Math.max(0, expiresMs - nowMs);
          const validForDays = Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
          const expiresOn = IsoDate.make(Str.slice(0, 10)(pending.expiresAt));

          const rendered = renderEmail(
            {
              id: "E04",
              workspace: { name: ws.issuingEntity.name },
              inviterName,
              inviteeEmail: pending.email,
              role: pending.role,
              url: inviteUrl,
              validForDays,
              expiresOn,
            },
            ws.defaults.language,
          );

          yield* emailSender.send(
            {
              to: [pending.email],
              replyTo: ws.issuingEntity.email ?? "",
              subject: rendered.subject,
              html: rendered.html,
              text: rendered.text,
              attachments: [],
              tags: {
                template: "E04",
                workspaceId,
                invitationId,
                epoch: String(epoch),
              },
            },
            { idempotencyKey: `${invitationId}:${epoch}` },
          );

          return { sent: true, sleepMillis: Math.round(remainingMs) };
        }).pipe(Effect.orDie),
      });

      if (!sent.sent) {
        return "skipped" as const;
      }

      const sleepDuration = expiryDuration ?? Duration.millis(sent.sleepMillis);
      yield* DurableClock.sleep({ name: "expiry", duration: sleepDuration });

      yield* Activity.make({
        name: "expire",
        execute: Effect.flatMap(Clock.currentTimeMillis, (ms) =>
          invitationJob.expirePending(
            workspaceId,
            invitationId,
            DateTime.formatIso(DateTime.makeUnsafe(ms)),
          ),
        ).pipe(Effect.asVoid, Effect.orDie),
      });

      return "sent_and_checked" as const;
    }),
  );

/**
 * Registers handlers for all Kvitbit workflows (`DocumentDelivery`, `AlertFanout`,
 * `NotificationDispatch`, `RecurringIssuance`, `DataExport`, `MemberInvitation`, `AddressBookProbe`,
 * `NotificationRelease`, `DigestWake`, `ImportLeaseExpiry`).
 */
export const makeWorkflowHandlersLayer = (options: WorkflowHandlerOptions = {}) => {
  const retrySchedule = options.deliveryRetrySchedule ?? DEFAULT_DELIVERY_RETRY_SCHEDULE;
  const normalizedOrigin = Str.replace(
    TRAILING_SLASHES,
    "",
  )(options.appOrigin ?? "http://localhost:8080");

  return Layer.mergeAll(
    documentDeliveryLayer(retrySchedule),
    alertFanoutLayer(retrySchedule),
    notificationDispatchLayer(retrySchedule),
    recurringIssuanceLayer(),
    dataExportLayer(),
    memberInvitationLayer(normalizedOrigin, options.invitationExpiryDuration),
    addressBookProbeLayer,
    notificationReleaseLayer,
    digestWakeLayer,
    importLeaseExpiryLayer,
  );
};

/** Live workflow handlers reading validated `APP_ORIGIN` from environment. */
export const WorkflowHandlersLive = loadValidatedAppOrigin.pipe(
  Effect.map((appOrigin) => makeWorkflowHandlersLayer({ appOrigin })),
  Layer.unwrap,
);
