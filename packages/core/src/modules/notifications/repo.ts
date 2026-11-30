/**
 * `NotificationsRepo`: `alert_events`, `notifications`, `notification_deliveries` and
 * `notification_preferences` (ADR-0009) with the conventions of src/store/tables.ts, plus
 * `NotificationsRepoMemory`. Inserts are idempotent (ON CONFLICT DO NOTHING) so a retried
 * emit or fan-out never fails its transaction.
 */
import type {
  AlertEventId,
  NotFound,
  NotificationChannel,
  NotificationDeliveryId,
  NotificationId,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type { StoreUnavailable } from "../../store/CoreStore";
import { type Collection, MemoryTables } from "../../store/tables";
import {
  ALERT_EVENTS_DEDUPE,
  type AlertEventRecord,
  AlertEventsTable,
  NOTIFICATION_DELIVERIES_CHANNEL,
  NOTIFICATIONS_USER_EVENT,
  NotificationDeliveriesTable,
  type NotificationDeliveryRecord,
  type NotificationRecord,
  NotificationsTable,
} from "./record";

/** One `notification_preferences` row (user-level, no Workspace). */
export interface NotificationPreference {
  readonly userId: UserId;
  readonly topic: string;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
}

type Fail = StoreUnavailable;

export class NotificationsRepo extends Context.Service<
  NotificationsRepo,
  {
    /** `ON CONFLICT (workspace_id, dedupe_key) DO NOTHING`; `false` when the event exists. */
    readonly insertEvent: (row: AlertEventRecord) => Effect.Effect<boolean, Fail>;
    readonly lockEvent: (
      workspaceId: WorkspaceId,
      id: AlertEventId,
    ) => Effect.Effect<AlertEventRecord, NotFound | Fail>;
    /** Stores `next` over the locked row (callers hold `lockEvent`). */
    readonly updateEvent: (next: AlertEventRecord) => Effect.Effect<AlertEventRecord, Fail>;
    /** Inserts or returns the existing row for (user, event). */
    readonly insertNotification: (
      row: NotificationRecord,
    ) => Effect.Effect<NotificationRecord, Fail>;
    readonly getNotification: (
      workspaceId: WorkspaceId,
      id: NotificationId,
    ) => Effect.Effect<NotificationRecord, NotFound | Fail>;
    /** Inserts or returns the existing row for (notification, channel). */
    readonly insertDelivery: (
      row: NotificationDeliveryRecord,
    ) => Effect.Effect<NotificationDeliveryRecord, Fail>;
    readonly lockDelivery: (
      workspaceId: WorkspaceId,
      id: NotificationDeliveryId,
    ) => Effect.Effect<NotificationDeliveryRecord, NotFound | Fail>;
    readonly getDelivery: (
      workspaceId: WorkspaceId,
      id: NotificationDeliveryId,
    ) => Effect.Effect<NotificationDeliveryRecord, NotFound | Fail>;
    /** Stores `next` over the locked row with revision + 1. */
    readonly updateDelivery: (
      next: NotificationDeliveryRecord,
    ) => Effect.Effect<NotificationDeliveryRecord, Fail>;
    /** Every external delivery of an event's notifications. */
    readonly deliveriesOfEvent: (
      workspaceId: WorkspaceId,
      alertEventId: AlertEventId,
    ) => Effect.Effect<ReadonlyArray<NotificationDeliveryRecord>, Fail>;
    /** Stored preferences of `userIds` for `topic`; a missing row means the default. */
    readonly preferences: (
      userIds: ReadonlyArray<UserId>,
      topic: string,
    ) => Effect.Effect<ReadonlyArray<NotificationPreference>, Fail>;
    readonly setPreference: (preference: NotificationPreference) => Effect.Effect<void, Fail>;
    /** Cross-tenant (OutboxReconcile): events `pending`/`fanning_out` with `updatedAt < before`. */
    readonly findStaleEvents: (
      before: string,
    ) => Effect.Effect<ReadonlyArray<AlertEventRecord>, Fail>;
    /** Cross-tenant (OutboxReconcile): deliveries `queued`/`sending` with `updatedAt < before`. */
    readonly findStaleDeliveries: (
      before: string,
    ) => Effect.Effect<ReadonlyArray<NotificationDeliveryRecord>, Fail>;
    /**
     * Cross-tenant (Housekeeping, 90-day TTL): deletes notifications created before `before`
     * and `fanned_out`/`failed` events created before it (cascading). Returns rows deleted.
     */
    readonly purgeBefore: (before: string) => Effect.Effect<number, Fail>;
  }
>()("@kvitbit/core/modules/notifications/repo/NotificationsRepo") {}

const orDie = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E | Fail, R>) =>
  Effect.catchIf(
    effect,
    (e): e is Exclude<E, Fail> => e._tag !== "StoreUnavailable",
    (e) => Effect.die(e),
  );

const prefKey = (p: Pick<NotificationPreference, "userId" | "topic" | "channel">) =>
  `${p.userId}\u0000${p.topic}\u0000${p.channel}`;

/** In-memory `NotificationsRepo` on `MemoryTables` (tests). */
export const NotificationsRepoMemory: Layer.Layer<NotificationsRepo, never, MemoryTables> =
  Layer.effect(
    NotificationsRepo,
    Effect.gen(function* () {
      const tables = yield* MemoryTables;
      const events = tables.collection(AlertEventsTable);
      const inbox = tables.collection(NotificationsTable);
      const deliveries = tables.collection(NotificationDeliveriesTable);
      const prefs = yield* Ref.make<ReadonlyMap<string, NotificationPreference>>(new Map());
      return NotificationsRepo.of({
        ...eventOps(events),
        ...inboxOps(inbox, prefs),
        ...deliveryOps(inbox, deliveries),
        ...purgeOps(events, inbox, deliveries),
      });
    }),
  );

const eventOps = (
  events: Collection<AlertEventRecord>,
): Pick<
  NotificationsRepo["Service"],
  "insertEvent" | "lockEvent" | "updateEvent" | "findStaleEvents"
> => ({
  insertEvent: Effect.fn("NotificationsRepo.insertEvent")(function* (row) {
    const found = yield* events.findUnique(ALERT_EVENTS_DEDUPE, [row.dedupeKey], row.workspaceId);
    if (Option.isSome(found)) return false;
    yield* orDie(events.insert(row));
    return true;
  }),
  lockEvent: Effect.fn("NotificationsRepo.lockEvent")((workspaceId, id) =>
    events.lock(workspaceId, id),
  ),
  updateEvent: Effect.fn("NotificationsRepo.updateEvent")((next) =>
    orDie(events.update(next, next.revision)),
  ),
  findStaleEvents: Effect.fn("NotificationsRepo.findStaleEvents")((before) =>
    events.listGlobal({
      whereIn: { status: ["pending", "fanning_out"] },
      range: { updatedAt: { lt: before } },
      orderBy: ["updatedAt"],
    }),
  ),
});

const inboxOps = (
  inbox: Collection<NotificationRecord>,
  prefs: Ref.Ref<ReadonlyMap<string, NotificationPreference>>,
): Pick<
  NotificationsRepo["Service"],
  "insertNotification" | "getNotification" | "preferences" | "setPreference"
> => ({
  insertNotification: Effect.fn("NotificationsRepo.insertNotification")(function* (row) {
    const found = yield* inbox.findUnique(NOTIFICATIONS_USER_EVENT, [row.userId, row.alertEventId]);
    if (Option.isSome(found)) return found.value;
    return yield* orDie(inbox.insert(row));
  }),
  getNotification: Effect.fn("NotificationsRepo.getNotification")((workspaceId, id) =>
    inbox.get(workspaceId, id),
  ),
  preferences: Effect.fn("NotificationsRepo.preferences")(function* (userIds, topic) {
    const all = yield* Ref.get(prefs);
    return EffectArray.filter(
      EffectArray.fromIterable(all.values()),
      (p) => p.topic === topic && userIds.includes(p.userId),
    );
  }),
  setPreference: Effect.fn("NotificationsRepo.setPreference")((preference) =>
    Ref.update(prefs, (all) => new Map(all).set(prefKey(preference), preference)),
  ),
});

const deliveryOps = (
  inbox: Collection<NotificationRecord>,
  deliveries: Collection<NotificationDeliveryRecord>,
): Pick<
  NotificationsRepo["Service"],
  | "insertDelivery"
  | "lockDelivery"
  | "getDelivery"
  | "updateDelivery"
  | "deliveriesOfEvent"
  | "findStaleDeliveries"
> => ({
  insertDelivery: Effect.fn("NotificationsRepo.insertDelivery")(function* (row) {
    const found = yield* deliveries.findUnique(NOTIFICATION_DELIVERIES_CHANNEL, [
      row.notificationId,
      row.channel,
    ]);
    if (Option.isSome(found)) return found.value;
    return yield* orDie(deliveries.insert(row));
  }),
  lockDelivery: Effect.fn("NotificationsRepo.lockDelivery")((workspaceId, id) =>
    deliveries.lock(workspaceId, id),
  ),
  getDelivery: Effect.fn("NotificationsRepo.getDelivery")((workspaceId, id) =>
    deliveries.get(workspaceId, id),
  ),
  updateDelivery: Effect.fn("NotificationsRepo.updateDelivery")((next) =>
    orDie(deliveries.update(next, next.revision)),
  ),
  deliveriesOfEvent: Effect.fn("NotificationsRepo.deliveriesOfEvent")(
    function* (workspaceId, alertEventId) {
      const rows = yield* inbox.list(workspaceId, { where: { alertEventId } });
      if (rows.length === 0) return [];
      return yield* deliveries.list(workspaceId, {
        whereIn: { notificationId: EffectArray.map(rows, (r) => r.id) },
      });
    },
  ),
  findStaleDeliveries: Effect.fn("NotificationsRepo.findStaleDeliveries")((before) =>
    deliveries.listGlobal({
      whereIn: { status: ["queued", "sending"] },
      range: { updatedAt: { lt: before } },
      orderBy: ["updatedAt"],
    }),
  ),
});

const purgeOps = (
  events: Collection<AlertEventRecord>,
  inbox: Collection<NotificationRecord>,
  deliveries: Collection<NotificationDeliveryRecord>,
): Pick<NotificationsRepo["Service"], "purgeBefore"> => ({
  purgeBefore: Effect.fn("NotificationsRepo.purgeBefore")(function* (before) {
    const old = { range: { createdAt: { lt: before } } } as const;
    const rows = yield* inbox.listGlobal(old);
    const children = yield* deliveries.listGlobal({
      whereIn: { notificationId: EffectArray.map(rows, (r) => r.id) },
    });
    const done = yield* events.listGlobal({
      ...old,
      whereIn: { status: ["fanned_out", "failed"] },
    });
    const removals = [
      ...EffectArray.map(children, (r) => deliveries.remove(r.workspaceId, r.id, r.revision)),
      ...EffectArray.map(rows, (r) => inbox.remove(r.workspaceId, r.id, r.revision)),
      ...EffectArray.map(done, (r) => events.remove(r.workspaceId, r.id, r.revision)),
    ];
    yield* orDie(Effect.all(removals, { discard: true, concurrency: 1 }));
    return rows.length + done.length;
  }),
});
