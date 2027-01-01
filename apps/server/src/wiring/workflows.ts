/**
 * Workflow starter ports (`DeliveryJobs`, `InvitationDelivery`, `ExportWorkflow`, and the
 * exact-time wakes `AddressBookProbeJobs`, `NotificationTimers`, `RecurringWakeups` and
 * `ImportLeaseWakeups`) backed by Effect Cluster's `WorkflowEngine` (core-ports 7.1-7.2).
 */
import {
  AddressBookProbeJobs,
  AlertJobs,
  DeliveryJobs,
  ExportWorkflow,
  ImportSessionJobs,
  InvitationDelivery,
  NotificationTimers,
  RecurringWakeups,
} from "@kvitbit/core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import type * as Workflow from "effect/workflow/Workflow";
import type * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { ImportLeaseWakeups } from "../imports/reconciliation";
import { makeWorkflowAttemptsRepo } from "../persistence/repos/workflowAttempts";
import { ImportSessionWorkflow } from "../runtime/importSessionWorkflow";
import {
  AddressBookProbeWorkflow,
  AlertFanoutWorkflow,
  DataExportWorkflow,
  DigestWakeWorkflow,
  DocumentDeliveryWorkflow,
  ImportLeaseExpiryWorkflow,
  MemberInvitationWorkflow,
  NotificationDispatchWorkflow,
  NotificationReleaseWorkflow,
  RecurringIssuanceWorkflow,
} from "../runtime/workflows";

type SqlEffect<A> = Effect.Effect<A, SqlError.SqlError>;

/** The workflow operations the J1a attempt protocol needs. */
interface AttemptWorkflow<P> {
  readonly executionId: (payload: P) => Effect.Effect<string>;
  readonly poll: (
    executionId: string,
  ) => Effect.Effect<
    Option.Option<Workflow.Result<unknown, unknown>>,
    never,
    WorkflowEngine.WorkflowEngine
  >;
  readonly execute: (
    payload: P,
    options: { readonly discard: true; readonly detached: true },
  ) => Effect.Effect<string, never, WorkflowEngine.WorkflowEngine>;
  readonly resume: (
    executionId: string,
  ) => Effect.Effect<void, never, WorkflowEngine.WorkflowEngine>;
}

/**
 * Rule J1a: while the intent row is active, start or resume its current `workflow_attempt`
 * execution; if that execution already completed, claim the next attempt and retry. The intent
 * row identifies the active attempt even when older workflow history is pruned.
 */
const startActiveAttempt = Effect.fnUntraced(function* <P>(
  workflow: AttemptWorkflow<P>,
  currentAttempt: SqlEffect<ReadonlyArray<{ readonly workflow_attempt: number }>>,
  claimNext: (attempt: number) => SqlEffect<unknown>,
  payloadFor: (attempt: number) => P,
) {
  let [row] = yield* currentAttempt;
  while (row !== undefined) {
    const payload = payloadFor(row.workflow_attempt);
    const execId = yield* workflow.executionId(payload);
    const status = yield* workflow.poll(execId);
    if (Option.isNone(status)) {
      yield* workflow.execute(payload, { discard: true, detached: true });
      return;
    }
    if (status.value._tag === "Suspended") {
      if (status.value.failed === true) yield* workflow.resume(execId);
      return;
    }
    // Claim the next execution before submitting it. Another sweep steps in after a
    // crash here, or reads the winner's attempt after a concurrent update.
    yield* claimNext(row.workflow_attempt);
    [row] = yield* currentAttempt;
  }
});

/**
 * `DeliveryJobs` bound to `DocumentDeliveryWorkflow`.
 *
 * Implements rule J1a: if execution 0 (keyed by `deliveryId`) already completed while the
 * intent row is still `queued` or `sending` (e.g. crash after claim/provider call), starts a
 * fresh reconcile execution. The intent row identifies the active attempt even when older
 * workflow history is pruned. Every run uses `deliveryId` as the provider idempotency key.
 */
export const DeliveryJobsLive: Layer.Layer<
  DeliveryJobs,
  never,
  WorkflowEngine.WorkflowEngine | SqlClient.SqlClient
> = Layer.effect(
  DeliveryJobs,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const attempts = makeWorkflowAttemptsRepo(sql);
    const ctx = yield* Effect.context<WorkflowEngine.WorkflowEngine>();
    return DeliveryJobs.of({
      start: Effect.fn("DeliveryJobs.start")(
        function* (workspaceId, deliveryId) {
          yield* startActiveAttempt(
            DocumentDeliveryWorkflow,
            attempts.activeDeliveryAttempt(workspaceId, deliveryId),
            (attempt) => attempts.claimNextDeliveryAttempt(workspaceId, deliveryId, attempt),
            (attempt) => ({ workspaceId, deliveryId, attempt }),
          );
        },
        Effect.provide(ctx),
        Effect.orDie,
      ),
    });
  }),
);

/**
 * `AlertJobs` bound to `AlertFanoutWorkflow` and `NotificationDispatchWorkflow` with the same
 * J1a attempt protocol as `DeliveryJobsLive`: a finished execution whose intent row is still
 * active gets a fresh `workflow_attempt` execution.
 */
const AlertJobsLive: Layer.Layer<
  AlertJobs,
  never,
  WorkflowEngine.WorkflowEngine | SqlClient.SqlClient
> = Layer.effect(
  AlertJobs,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const attempts = makeWorkflowAttemptsRepo(sql);
    const ctx = yield* Effect.context<WorkflowEngine.WorkflowEngine>();
    return AlertJobs.of({
      startFanout: Effect.fn("AlertJobs.startFanout")(
        function* (workspaceId, alertEventId) {
          yield* startActiveAttempt(
            AlertFanoutWorkflow,
            attempts.activeAlertEventAttempt(workspaceId, alertEventId),
            (attempt) => attempts.claimNextAlertEventAttempt(workspaceId, alertEventId, attempt),
            (attempt) => ({ workspaceId, alertEventId, attempt }),
          );
        },
        Effect.provide(ctx),
        Effect.orDie,
      ),
      startDispatch: Effect.fn("AlertJobs.startDispatch")(
        function* (workspaceId, deliveryId) {
          yield* startActiveAttempt(
            NotificationDispatchWorkflow,
            attempts.activeNotificationDeliveryAttempt(workspaceId, deliveryId),
            (attempt) =>
              attempts.claimNextNotificationDeliveryAttempt(workspaceId, deliveryId, attempt),
            (attempt) => ({ workspaceId, deliveryId, attempt }),
          );
        },
        Effect.provide(ctx),
        Effect.orDie,
      ),
    });
  }),
);

/** `InvitationDelivery` bound to `MemberInvitationWorkflow` (`${invitationId}:${epoch}`). */
const InvitationDeliveryLive: Layer.Layer<
  InvitationDelivery,
  never,
  WorkflowEngine.WorkflowEngine
> = Effect.context<WorkflowEngine.WorkflowEngine>().pipe(
  Effect.map((ctx) =>
    InvitationDelivery.of({
      start: Effect.fn("InvitationDelivery.start")((send) =>
        MemberInvitationWorkflow.execute(
          {
            workspaceId: send.workspaceId,
            invitationId: send.invitationId,
            epoch: send.epoch,
          },
          { discard: true, detached: true },
        ).pipe(Effect.provide(ctx), Effect.asVoid),
      ),
    }),
  ),
  Layer.effect(InvitationDelivery),
);

/** `ExportWorkflow` bound to `DataExportWorkflow` (`exportId`). */
const ExportWorkflowLive: Layer.Layer<ExportWorkflow, never, WorkflowEngine.WorkflowEngine> =
  Effect.context<WorkflowEngine.WorkflowEngine>().pipe(
    Effect.map((ctx) =>
      ExportWorkflow.of({
        start: Effect.fn("ExportWorkflow.start")((job) =>
          DataExportWorkflow.execute(
            { workspaceId: job.workspaceId, exportId: job.exportId },
            { discard: true, detached: true },
          ).pipe(Effect.provide(ctx), Effect.asVoid),
        ),
      }),
    ),
    Layer.effect(ExportWorkflow),
  );

/**
 * A wake start runs after commit or from another wake; a failure is logged and the daily safety
 * net (recurring and probe crons, housekeeping's release and digest pass) starts it again.
 */
const logWakeFailure =
  (wake: string) =>
  <A, E, R>(start: Effect.Effect<A, E, R>): Effect.Effect<void, never, R> =>
    start.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning(`Starting the ${wake} wake failed`, cause),
      ),
    );

/** `AddressBookProbeJobs` bound to `AddressBookProbeWorkflow` (`bookId:probeAttempt:dueAtMs`). */
export const AddressBookProbeJobsLive: Layer.Layer<
  AddressBookProbeJobs,
  never,
  WorkflowEngine.WorkflowEngine
> = Effect.context<WorkflowEngine.WorkflowEngine>().pipe(
  Effect.map((ctx) =>
    AddressBookProbeJobs.of({
      schedule: Effect.fn("AddressBookProbeJobs.schedule")((wake) =>
        AddressBookProbeWorkflow.execute(wake, { discard: true, detached: true }).pipe(
          Effect.provide(ctx),
          logWakeFailure("address-book probe"),
        ),
      ),
    }),
  ),
  Layer.effect(AddressBookProbeJobs),
);

/** `NotificationTimers` bound to `NotificationReleaseWorkflow` and `DigestWakeWorkflow`. */
export const NotificationTimersLive: Layer.Layer<
  NotificationTimers,
  never,
  WorkflowEngine.WorkflowEngine
> = Effect.context<WorkflowEngine.WorkflowEngine>().pipe(
  Effect.map((ctx) =>
    NotificationTimers.of({
      release: Effect.fn("NotificationTimers.release")((deliverAfter) =>
        NotificationReleaseWorkflow.execute(
          { deliverAfter },
          { discard: true, detached: true },
        ).pipe(Effect.provide(ctx), logWakeFailure("quiet-hours release")),
      ),
      digest: Effect.fn("NotificationTimers.digest")((wake) =>
        DigestWakeWorkflow.execute(wake, { discard: true, detached: true }).pipe(
          Effect.provide(ctx),
          logWakeFailure("digest"),
        ),
      ),
    }),
  ),
  Layer.effect(NotificationTimers),
);

/** `RecurringWakeups` bound to `RecurringIssuanceWorkflow` (`scheduleId:occurrence:revision`). */
export const RecurringWakeupsLive: Layer.Layer<
  RecurringWakeups,
  never,
  WorkflowEngine.WorkflowEngine
> = Effect.context<WorkflowEngine.WorkflowEngine>().pipe(
  Effect.map((ctx) =>
    RecurringWakeups.of({
      schedule: Effect.fn("RecurringWakeups.schedule")((wake) =>
        RecurringIssuanceWorkflow.execute(
          {
            workspaceId: wake.workspaceId,
            scheduleId: wake.scheduleId,
            occurrence: wake.occurrence,
            revision: wake.revision,
          },
          { discard: true, detached: true },
        ).pipe(Effect.provide(ctx), logWakeFailure("recurring issuance")),
      ),
    }),
  ),
  Layer.effect(RecurringWakeups),
);

/**
 * `ImportLeaseWakeups` bound to `ImportLeaseExpiryWorkflow` (`attemptId:dueAtMs`). A failed start
 * leaves the attempt for admission, status lookup and daily housekeeping to fence.
 */
export const ImportLeaseWakeupsLive: Layer.Layer<never, never, WorkflowEngine.WorkflowEngine> =
  Effect.context<WorkflowEngine.WorkflowEngine>().pipe(
    Effect.map((ctx) =>
      ImportLeaseWakeups.of({
        schedule: Effect.fn("ImportLeaseWakeups.schedule")((wake) =>
          ImportLeaseExpiryWorkflow.execute(wake, { discard: true, detached: true }).pipe(
            Effect.provide(ctx),
            logWakeFailure("import lease expiry"),
          ),
        ),
      }),
    ),
    Layer.effect(ImportLeaseWakeups),
  );

/** `ImportSessionJobs` bound to `ImportSessionWorkflow` (`sessionId:wake`, ADR 0019). */
export const ImportSessionJobsLive: Layer.Layer<
  ImportSessionJobs,
  never,
  WorkflowEngine.WorkflowEngine
> = Effect.context<WorkflowEngine.WorkflowEngine>().pipe(
  Effect.map((ctx) =>
    ImportSessionJobs.of({
      start: Effect.fn("ImportSessionJobs.start")((wake) =>
        ImportSessionWorkflow.execute(wake, { discard: true, detached: true }).pipe(
          Effect.provide(ctx),
          logWakeFailure("import session"),
        ),
      ),
    }),
  ),
  Layer.effect(ImportSessionJobs),
);

/** All workflow starter ports merged. */
export const WorkflowStartersLive: Layer.Layer<
  | DeliveryJobs
  | AlertJobs
  | InvitationDelivery
  | ExportWorkflow
  | AddressBookProbeJobs
  | NotificationTimers
  | RecurringWakeups
  | ImportSessionJobs,
  never,
  WorkflowEngine.WorkflowEngine | SqlClient.SqlClient
> = Layer.mergeAll(
  DeliveryJobsLive,
  AlertJobsLive,
  InvitationDeliveryLive,
  ExportWorkflowLive,
  AddressBookProbeJobsLive,
  NotificationTimersLive,
  RecurringWakeupsLive,
  ImportLeaseWakeupsLive,
  ImportSessionJobsLive,
);
