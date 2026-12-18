/**
 * `Alerts.emit` (ADR-0009 "Intent row and fan-out"): writes one `alert_events` row in the
 * caller's transaction (deduplicated on `(workspace_id, dedupe_key)`) and starts
 * `AlertFanoutWorkflow` after the outermost transaction commits. A rollback leaves no event and
 * starts nothing; a lost start is recovered by `reconcileStaleAlerts`.
 */
import {
  AlertEventId,
  type AlertParams,
  type UserId,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { IdGenerator, newId } from "../../shared/ids";
import { CoreStore, type StoreUnavailable } from "../../store/CoreStore";
import { AlertJobs, AlertJobsMemory } from "./jobs";
import { PersonalWebhooksRepoMemory } from "./personal-webhooks-repo";
import { NotificationsRepo, NotificationsRepoMemory } from "./repo";
import { NotificationSettingsRepoMemory } from "./settings-repo";
import { NotificationTimersMemory } from "./timers";
import { TOPIC_POLICY } from "./topics";

export interface AlertInput {
  readonly workspaceId: WorkspaceId;
  readonly params: AlertParams;
  readonly actorUserId: UserId | null;
  readonly resource: { readonly type: string; readonly id: string } | null;
  /** One logical event per key and Workspace; a repeated emit is a no-op. */
  readonly dedupeKey: string;
}

/**
 * When true, `Alerts.emit` skips opt-in business topics (`!defaultEnabled`), preventing bulk
 * imports from flooding Member Alerts or outbound webhooks (ADR-0016 §2).
 */
export const SuppressBusinessAlerts = Context.Reference<boolean>(
  "@kvitbit/core/modules/notifications/emit/SuppressBusinessAlerts",
  { defaultValue: () => false },
);

export class Alerts extends Context.Service<
  Alerts,
  {
    /** Only inside `CoreStore.transaction`. */
    readonly emit: (input: AlertInput) => Effect.Effect<void, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/notifications/emit/Alerts") {}

export const AlertsLive: Layer.Layer<
  Alerts,
  never,
  CoreStore | NotificationsRepo | AlertJobs | IdGenerator
> = Layer.effect(
  Alerts,
  Effect.gen(function* () {
    const store = yield* CoreStore;
    const repo = yield* NotificationsRepo;
    const jobs = yield* AlertJobs;
    const ids = yield* IdGenerator;
    return Alerts.of({
      emit: Effect.fn("Alerts.emit")(function* (input) {
        const policy = TOPIC_POLICY[input.params.topic];
        if (!policy.defaultEnabled && (yield* SuppressBusinessAlerts)) return;
        const id = yield* Effect.provideService(newId(AlertEventId.make), IdGenerator, ids);
        const at = yield* Effect.map(DateTime.now, DateTime.formatIso);
        const inserted = yield* repo.insertEvent({
          id,
          workspaceId: input.workspaceId,
          revision: 1,
          topic: input.params.topic,
          severity: policy.severity,
          actorUserId: input.actorUserId,
          params: input.params,
          resourceType: input.resource?.type ?? null,
          resourceId: input.resource?.id ?? null,
          dedupeKey: input.dedupeKey,
          status: "pending",
          workflowAttempt: 0,
          updatedAt: at,
          createdAt: at,
        });
        if (inserted) yield* store.afterCommit(jobs.startFanout(input.workspaceId, id));
      }),
    });
  }),
);

/** `AlertsLive` on the in-memory repos and recorded job and timer starts (module test layers). */
export const AlertsTestLayer = AlertsLive.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      NotificationsRepoMemory,
      NotificationSettingsRepoMemory,
      PersonalWebhooksRepoMemory,
      AlertJobsMemory,
      NotificationTimersMemory,
    ),
  ),
);
