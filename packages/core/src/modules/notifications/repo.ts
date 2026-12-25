/**
 * `NotificationsRepo`: `alert_events`, `notifications`, `notification_deliveries` and
 * `notification_preferences` (ADR-0009) with the conventions of src/store/tables.ts, plus
 * `NotificationsRepoMemory`. Inserts are idempotent (ON CONFLICT DO NOTHING) so a retried
 * emit or fan-out never fails its transaction.
 */
import type {
  AlertEventId,
  DigestMode,
  NotFound,
  NotificationDeliveryId,
  NotificationId,
  PersonalChannel,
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
import { type Collection, MemoryTables, type Query } from "../../store/tables";
import {
  ALERT_EVENTS_DEDUPE,
  type AlertEventRecord,
  AlertEventsTable,
  deliveryChannel,
  deliveryTargetKey,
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
  readonly channel: PersonalChannel;
  readonly enabled: boolean;
  /** Email cadence (ADR-0011); other channels store `instant`. */
  readonly digestMode: DigestMode;
}

type Fail = StoreUnavailable;

export interface InboxQuery {
  readonly userId: UserId;
  readonly workspaceIds: ReadonlyArray<WorkspaceId>;
  readonly unreadOnly: boolean;
  readonly limit: number;
  /** `[createdAt, id]` of the last row of the previous page. */
  readonly after: readonly [string, string] | null;
}

export interface UnreadSummary {
  readonly count: number;
  readonly newest: string | null;
}

export interface MarkReadInput {
  readonly userId: UserId;
  readonly workspaceIds: ReadonlyArray<WorkspaceId>;
  readonly id: NotificationId | null;
  readonly at: string;
}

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
    /** Inserts or returns the existing row for (notification, channel, targetAddress). */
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
    /** Every stored preference of one user (account settings). */
    readonly preferencesOfUser: (
      userId: UserId,
    ) => Effect.Effect<ReadonlyArray<NotificationPreference>, Fail>;
    /** Users with a user-level email preference in digest mode `mode` (ADR-0011). */
    readonly digestUsers: (mode: "daily" | "weekly") => Effect.Effect<ReadonlyArray<UserId>, Fail>;
    /** The user's rows in `workspaceIds` created after `since`, archived ones too (digests). */
    readonly listSince: (
      userId: UserId,
      workspaceIds: ReadonlyArray<WorkspaceId>,
      since: string,
    ) => Effect.Effect<ReadonlyArray<NotificationRecord>, Fail>;
    /** The user's inbox in `workspaceIds`, newest first, keyset-paged after `after`. */
    readonly listInbox: (
      query: InboxQuery,
    ) => Effect.Effect<ReadonlyArray<NotificationRecord>, Fail>;
    /** Unread rows of the user in `workspaceIds` and the newest unread `createdAt`. */
    readonly unreadSummary: (
      userId: UserId,
      workspaceIds: ReadonlyArray<WorkspaceId>,
    ) => Effect.Effect<UnreadSummary, Fail>;
    /** The user's own row by id, in any Workspace. */
    readonly findOwnNotification: (
      userId: UserId,
      id: NotificationId,
    ) => Effect.Effect<Option.Option<NotificationRecord>, Fail>;
    /** Sets `readAt` on the user's unread rows (all of `workspaceIds`, or only `id`). */
    readonly markRead: (input: MarkReadInput) => Effect.Effect<number, Fail>;
    /** Cross-tenant (OutboxReconcile): events `pending`/`fanning_out` with `updatedAt < before`. */
    readonly findStaleEvents: (
      before: string,
    ) => Effect.Effect<ReadonlyArray<AlertEventRecord>, Fail>;
    /** Cross-tenant (OutboxReconcile): deliveries `queued`/`sending` with `updatedAt < before`. */
    readonly findStaleDeliveries: (
      before: string,
    ) => Effect.Effect<ReadonlyArray<NotificationDeliveryRecord>, Fail>;
    /** Those of `ids` with an email delivery row or an explicit `digestedAt` stamp. */
    readonly emailedAmong: (
      ids: ReadonlyArray<NotificationId>,
    ) => Effect.Effect<ReadonlyArray<NotificationId>, Fail>;
    /** Stamps `digestedAt` on `ids` not yet digested (replaces legacy `"digest"` sentinel rows). */
    readonly markDigested: (
      ids: ReadonlyArray<NotificationId>,
      at: string,
    ) => Effect.Effect<void, Fail>;
    /** Cross-tenant (digest sweep): `deferred` deliveries with `deliverAfter <= at`. */
    readonly findDueDeferred: (
      at: string,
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
        ...userInboxOps(inbox, prefs),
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

const unreadOf = (
  inbox: Collection<NotificationRecord>,
  userId: UserId,
  workspaceIds: ReadonlyArray<WorkspaceId>,
) =>
  workspaceIds.length === 0
    ? Effect.succeed<ReadonlyArray<NotificationRecord>>([])
    : inbox.listGlobal({
        where: { userId, readAt: null, inAppVisible: true, archivedAt: null },
        whereIn: { workspaceId: workspaceIds },
        orderBy: ["createdAt"],
        direction: "desc",
      });

const userInboxOps = (
  inbox: Collection<NotificationRecord>,
  prefs: Ref.Ref<ReadonlyMap<string, NotificationPreference>>,
): Pick<
  NotificationsRepo["Service"],
  | "preferencesOfUser"
  | "digestUsers"
  | "listSince"
  | "listInbox"
  | "unreadSummary"
  | "findOwnNotification"
  | "markRead"
> => ({
  digestUsers: Effect.fn("NotificationsRepo.digestUsers")(function* (mode) {
    const all = yield* Ref.get(prefs);
    const rows = EffectArray.filter(
      EffectArray.fromIterable(all.values()),
      (p) => p.channel === "email" && p.digestMode === mode,
    );
    return EffectArray.dedupe(EffectArray.map(rows, (p) => p.userId));
  }),
  listSince: Effect.fn("NotificationsRepo.listSince")(function* (userId, workspaceIds, since) {
    if (workspaceIds.length === 0) return [];
    return yield* inbox.listGlobal({
      where: { userId },
      whereIn: { workspaceId: workspaceIds },
      range: { createdAt: { gt: since } },
      orderBy: ["createdAt"],
    });
  }),
  preferencesOfUser: Effect.fn("NotificationsRepo.preferencesOfUser")(function* (userId) {
    const all = yield* Ref.get(prefs);
    return EffectArray.filter(EffectArray.fromIterable(all.values()), (p) => p.userId === userId);
  }),
  listInbox: Effect.fn("NotificationsRepo.listInbox")(function* (q) {
    if (q.workspaceIds.length === 0) return [];
    const query: Query<NotificationRecord> = {
      where: q.unreadOnly
        ? { userId: q.userId, readAt: null, inAppVisible: true, archivedAt: null }
        : { userId: q.userId, inAppVisible: true, archivedAt: null },
      whereIn: { workspaceId: q.workspaceIds },
      orderBy: ["createdAt"],
      direction: "desc",
      limit: q.limit,
    };
    return yield* inbox.listGlobal(q.after === null ? query : { ...query, after: q.after });
  }),
  unreadSummary: Effect.fn("NotificationsRepo.unreadSummary")(function* (userId, workspaceIds) {
    const rows = yield* unreadOf(inbox, userId, workspaceIds);
    return { count: rows.length, newest: rows[0]?.createdAt ?? null };
  }),
  findOwnNotification: Effect.fn("NotificationsRepo.findOwnNotification")(function* (userId, id) {
    const rows = yield* inbox.listGlobal({ where: { userId, id } });
    return EffectArray.head(rows);
  }),
  markRead: Effect.fn("NotificationsRepo.markRead")(function* (input) {
    const rows = yield* unreadOf(inbox, input.userId, input.workspaceIds);
    const targets = EffectArray.filter(rows, (r) => input.id === null || r.id === input.id);
    yield* orDie(
      Effect.forEach(targets, (r) => inbox.update({ ...r, readAt: input.at }, r.revision), {
        discard: true,
        concurrency: 1,
      }),
    );
    return targets.length;
  }),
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
  | "findDueDeferred"
  | "emailedAmong"
  | "markDigested"
> => ({
  emailedAmong: Effect.fn("NotificationsRepo.emailedAmong")(function* (ids) {
    if (ids.length === 0) return [];
    const [deliveryRows, inboxRows] = yield* Effect.all(
      [
        deliveries.listGlobal({ whereIn: { notificationId: ids } }),
        inbox.listGlobal({ whereIn: { id: ids } }),
      ],
      { concurrency: 1 },
    );
    const delivered = EffectArray.filter(deliveryRows, (r) => r.target._tag === "Email");
    const digested = EffectArray.filter(inboxRows, (r) => r.digestedAt !== null);
    return EffectArray.dedupe([
      ...EffectArray.map(delivered, (r) => r.notificationId),
      ...EffectArray.map(digested, (r) => r.id),
    ]);
  }),
  markDigested: Effect.fn("NotificationsRepo.markDigested")(function* (ids, at) {
    if (ids.length === 0) return;
    const rows = yield* inbox.listGlobal({ whereIn: { id: ids } });
    const pending = EffectArray.filter(rows, (r) => r.digestedAt === null);
    yield* orDie(
      Effect.forEach(pending, (r) => inbox.update({ ...r, digestedAt: at }, r.revision), {
        discard: true,
        concurrency: 1,
      }),
    );
  }),
  findDueDeferred: Effect.fn("NotificationsRepo.findDueDeferred")((at) =>
    deliveries.listGlobal({
      where: { status: "deferred" },
      range: { deliverAfter: { lte: at } },
      orderBy: ["deliverAfter"],
    }),
  ),
  insertDelivery: Effect.fn("NotificationsRepo.insertDelivery")(function* (row) {
    const found = yield* deliveries.findUnique(NOTIFICATION_DELIVERIES_CHANNEL, [
      row.notificationId,
      deliveryChannel(row.target),
      deliveryTargetKey(row.target),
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
