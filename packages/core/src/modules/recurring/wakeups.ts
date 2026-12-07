/**
 * Exact-time wakes for Recurring Schedules (core-ports 7.2). Every write that leaves a schedule
 * attached, unpaused and with a next occurrence asks `RecurringWakeups` (after commit) for one
 * RecurringIssuance wake keyed `${scheduleId}:${occurrence}:${revision}`. The wake sleeps until
 * the occurrence's Prague midnight plus a margin, then issues only while the schedule is still at
 * that revision. RecurringSweep starts the same key once a day as the safety net.
 */
import type { IsoDate, ScheduleId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { pragueDate, pragueStartOfDay } from "../../engines/calendar";
import type { StoreUnavailable } from "../../store/CoreStore";
import { CoreStore } from "../../store/CoreStore";
import type { ScheduleRow } from "./repo";
import { RecurringRepo } from "./repo";

/** One occurrence of one schedule revision; the RecurringIssuance workflow payload. */
export interface RecurringWake {
  readonly workspaceId: WorkspaceId;
  readonly scheduleId: ScheduleId;
  readonly occurrence: IsoDate;
  readonly revision: number;
}

/** The RecurringIssuance workflow key. A new revision gets a new key, so a finished run never dedupes a later legitimate one. */
export const wakeKey = (wake: Pick<RecurringWake, "scheduleId" | "occurrence" | "revision">) =>
  `${wake.scheduleId}:${wake.occurrence}:${wake.revision}`;

/**
 * Starts the RecurringIssuance workflow for `wake` (detached, keyed by `wakeKey`). Integration
 * binds it to `Workflow.execute`; a failed start is only logged, the daily sweep recovers it.
 */
export class RecurringWakeups extends Context.Service<
  RecurringWakeups,
  { readonly schedule: (wake: RecurringWake) => Effect.Effect<void> }
>()("@kvitbit/core/modules/recurring/wakeups/RecurringWakeups") {}

export class RequestedRecurringWakes extends Context.Service<
  RequestedRecurringWakes,
  Ref.Ref<ReadonlyArray<RecurringWake>>
>()("@kvitbit/core/modules/recurring/wakeups/RequestedRecurringWakes") {}

/** Records every requested wake; tests run the occurrences themselves. */
export const RecurringWakeupsMemory: Layer.Layer<RecurringWakeups | RequestedRecurringWakes> =
  Layer.effect(
    RecurringWakeups,
    Effect.map(RequestedRecurringWakes, (requested) =>
      RecurringWakeups.of({
        schedule: Effect.fn("RecurringWakeups.schedule")((wake) =>
          Ref.update(requested, (all) => [...all, wake]),
        ),
      }),
    ),
  ).pipe(
    Layer.provideMerge(
      Layer.effect(RequestedRecurringWakes, Ref.make<ReadonlyArray<RecurringWake>>([])),
    ),
  );

/** How long after the occurrence's Prague midnight its wake fires (clock skew margin). */
export const WAKE_MARGIN_MS = 60_000;

/** The instant (epoch ms) the wake for `occurrence` fires. */
export const wakeDueAt = (occurrence: IsoDate): number =>
  pragueStartOfDay(occurrence) + WAKE_MARGIN_MS;

/** The wake a schedule row needs: none while detached, paused or ended. */
export const wakeOf = (row: ScheduleRow): Option.Option<RecurringWake> =>
  row.detachedAt !== null || row.pausedAt !== null || row.nextOccurrence === null
    ? Option.none()
    : Option.some({
        workspaceId: row.workspaceId,
        scheduleId: row.id,
        occurrence: row.nextOccurrence,
        revision: row.revision,
      });

/** Registers the wake `row` needs to start after the surrounding transaction commits. */
export const requestWake: {
  (
    store: CoreStore["Service"],
    wakeups: RecurringWakeups["Service"],
  ): (row: ScheduleRow) => Effect.Effect<void>;
  (
    row: ScheduleRow,
    store: CoreStore["Service"],
    wakeups: RecurringWakeups["Service"],
  ): Effect.Effect<void>;
} = Fn.dual(
  3,
  (
    row: ScheduleRow,
    store: CoreStore["Service"],
    wakeups: RecurringWakeups["Service"],
  ): Effect.Effect<void> =>
    Option.match(wakeOf(row), {
      onNone: () => Effect.void,
      onSome: (wake) => store.afterCommit(wakeups.schedule(wake)),
    }),
);

/** What a woken RecurringIssuance does: issue, sleep again until `dueAtMs`, or end. */
export type WakeStatus =
  | { readonly _tag: "Due" }
  | { readonly _tag: "Early"; readonly dueAtMs: number }
  | { readonly _tag: "Superseded" };

/**
 * Pure: a wake is current only while the schedule is attached, unpaused, at the wake's revision
 * and still waiting for its occurrence. A current wake before the occurrence's Prague date is
 * `Early`, never a skip, so it cannot complete its key without issuing.
 */
export const wakeStatus: {
  (wake: RecurringWake, today: IsoDate): (row: ScheduleRow | null) => WakeStatus;
  (row: ScheduleRow | null, wake: RecurringWake, today: IsoDate): WakeStatus;
} = Fn.dual(3, (row: ScheduleRow | null, wake: RecurringWake, today: IsoDate): WakeStatus => {
  if (
    row === null ||
    Option.isNone(wakeOf(row)) ||
    row.revision !== wake.revision ||
    row.nextOccurrence !== wake.occurrence
  ) {
    return { _tag: "Superseded" };
  }
  return wake.occurrence > today
    ? { _tag: "Early", dueAtMs: wakeDueAt(wake.occurrence) }
    : { _tag: "Due" };
});

/**
 * Reads the schedule and decides the wake (`wakeStatus`); a deleted schedule supersedes it. An
 * early wake retries no sooner than a margin from now, so clock skew between workers cannot spin.
 */
export const checkWake = Effect.fn("RecurringWakeups.check")(function* (
  wake: RecurringWake,
): Effect.fn.Return<WakeStatus, StoreUnavailable, CoreStore | RecurringRepo> {
  const store = yield* CoreStore;
  const repo = yield* RecurringRepo;
  const row = yield* store.transaction(repo.lockSchedule(wake.workspaceId, wake.scheduleId)).pipe(
    Effect.map((schedule): ScheduleRow | null => schedule),
    Effect.catchTag("NotFound", () => Effect.succeed(null)),
  );
  const nowMs = yield* Clock.currentTimeMillis;
  const status = wakeStatus(row, wake, pragueDate(nowMs));
  return status._tag === "Early"
    ? { _tag: "Early", dueAtMs: Math.max(status.dueAtMs, nowMs + WAKE_MARGIN_MS) }
    : status;
});
