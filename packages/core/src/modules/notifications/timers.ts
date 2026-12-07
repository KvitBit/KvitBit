/**
 * `NotificationTimers` (ADR-0011): exact-time wakes for quiet-hours releases and digest slots.
 * Integration binds `release` to a workflow keyed by the `deliverAfter` instant (recipients whose
 * windows end together share one wake) and `digest` to one keyed `digest:userId:kind:slot`; each
 * sleeps on the durable clock, then runs `releaseDeferred` or `runDigestWake`. Housekeeping's
 * daily release and digest pass recovers a lost start. `NotificationTimersMemory` records them.
 */
import type { UserId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { DigestKind } from "./settings";

/** One digest slot of one user and kind (`slot` is the ISO instant of 08:00 local). */
export interface DigestWake {
  readonly userId: UserId;
  readonly kind: DigestKind;
  readonly slot: string;
}

export type StartedNotificationTimer =
  | { readonly _tag: "Release"; readonly deliverAfter: string }
  | ({ readonly _tag: "Digest" } & DigestWake);

export class NotificationTimers extends Context.Service<
  NotificationTimers,
  {
    /** Releases deferred rows once `deliverAfter` (ISO) has passed. */
    readonly release: (deliverAfter: string) => Effect.Effect<void>;
    readonly digest: (wake: DigestWake) => Effect.Effect<void>;
  }
>()("@kvitbit/core/modules/notifications/timers/NotificationTimers") {}

export class StartedNotificationTimers extends Context.Service<
  StartedNotificationTimers,
  Ref.Ref<ReadonlyArray<StartedNotificationTimer>>
>()("@kvitbit/core/modules/notifications/timers/StartedNotificationTimers") {}

export const NotificationTimersMemory: Layer.Layer<NotificationTimers | StartedNotificationTimers> =
  Layer.effect(
    NotificationTimers,
    Effect.map(StartedNotificationTimers, (started) =>
      NotificationTimers.of({
        release: Effect.fn("NotificationTimers.release")((deliverAfter) =>
          Ref.update(started, (all) => [...all, { _tag: "Release" as const, deliverAfter }]),
        ),
        digest: Effect.fn("NotificationTimers.digest")((wake) =>
          Ref.update(started, (all) => [...all, { _tag: "Digest" as const, ...wake }]),
        ),
      }),
    ),
  ).pipe(
    Layer.provideMerge(
      Layer.effect(
        StartedNotificationTimers,
        Ref.make<ReadonlyArray<StartedNotificationTimer>>([]),
      ),
    ),
  );
