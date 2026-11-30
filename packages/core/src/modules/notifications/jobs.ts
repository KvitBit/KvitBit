/**
 * `AlertJobs`: starts `AlertFanoutWorkflow` for a committed `alert_events` row and
 * `NotificationDispatchWorkflow` for a queued `notification_deliveries` row (rule J1).
 * Integration binds both to `Workflow.execute` keyed by the row id; reconcile restarts stale rows
 * through the same `start*`, which must re-run a finished execution whose row is still
 * non-terminal (J1a). `AlertJobsMemory` records the starts so tests run the steps themselves.
 */
import type { AlertEventId, NotificationDeliveryId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

export type StartedAlertJob =
  | { readonly _tag: "Fanout"; readonly workspaceId: WorkspaceId; readonly id: AlertEventId }
  | {
      readonly _tag: "Dispatch";
      readonly workspaceId: WorkspaceId;
      readonly id: NotificationDeliveryId;
    };

export class AlertJobs extends Context.Service<
  AlertJobs,
  {
    readonly startFanout: (workspaceId: WorkspaceId, id: AlertEventId) => Effect.Effect<void>;
    readonly startDispatch: (
      workspaceId: WorkspaceId,
      id: NotificationDeliveryId,
    ) => Effect.Effect<void>;
  }
>()("@kvitbit/core/modules/notifications/jobs/AlertJobs") {}

export class StartedAlertJobs extends Context.Service<
  StartedAlertJobs,
  Ref.Ref<ReadonlyArray<StartedAlertJob>>
>()("@kvitbit/core/modules/notifications/jobs/StartedAlertJobs") {}

export const AlertJobsMemory: Layer.Layer<AlertJobs | StartedAlertJobs> = Layer.effect(
  AlertJobs,
  Effect.map(StartedAlertJobs, (started) =>
    AlertJobs.of({
      startFanout: Effect.fn("AlertJobs.startFanout")((workspaceId, id) =>
        Ref.update(started, (all) => [...all, { _tag: "Fanout" as const, workspaceId, id }]),
      ),
      startDispatch: Effect.fn("AlertJobs.startDispatch")((workspaceId, id) =>
        Ref.update(started, (all) => [...all, { _tag: "Dispatch" as const, workspaceId, id }]),
      ),
    }),
  ),
).pipe(
  Layer.provideMerge(Layer.effect(StartedAlertJobs, Ref.make<ReadonlyArray<StartedAlertJob>>([]))),
);
