/**
 * `PersonalWebhooksRepo`: the account-scoped `personal_webhooks` table (ADR-0016 §4) and its
 * in-memory twin. Signing secrets are stored only as ciphertext (`WebhookSecretCipher`).
 * Personal webhook deliveries flow through `notification_deliveries` (`channel = 'webhook'`,
 * `target_address = personal_webhook.id`), inheriting quiet-hours deferral and J3 re-checks.
 */
import type {
  AlertEventId,
  NotificationDeliveryId,
  NotificationId,
  PersonalWebhookId,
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
  NotificationDeliveriesTable,
  type NotificationDeliveryRecord,
  type NotificationRecord,
  NotificationsTable,
} from "./record";
import {
  compareDeliveriesNewestFirst,
  isAfterDeliveryCursor,
  type WebhookDeliveryPageQuery,
  type WebhookDeliveryResult,
} from "./webhooks-repo";

export interface PersonalWebhookRecord {
  readonly id: PersonalWebhookId;
  readonly userId: UserId;
  readonly name: string;
  readonly url: string;
  readonly secretCiphertext: string;
  readonly previousSecretCiphertext: string | null;
  readonly previousSecretExpiresAt: string | null;
  /** `null` matches every Workspace the user is a live Member of; array restricts to those IDs. */
  readonly workspaceFilterIds: ReadonlyArray<WorkspaceId> | null;
  /** Strings, not `AlertTopic`: a row written by a newer build still loads. */
  readonly topics: ReadonlyArray<string>;
  readonly enabled: boolean;
  readonly lastDeliveredAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PersonalWebhookRotateSecretInput {
  readonly userId: UserId;
  readonly id: PersonalWebhookId;
  readonly secretCiphertext: string;
  readonly previousSecretCiphertext: string | null;
  readonly previousSecretExpiresAt: string | null;
  readonly updatedAt: string;
}

/** One personal webhook delivery read from `notification_deliveries` joined to `notifications`. */
export interface PersonalWebhookDeliveryRow {
  readonly id: NotificationDeliveryId;
  readonly workspaceId: WorkspaceId;
  readonly notificationId: NotificationId;
  readonly alertEventId: AlertEventId;
  readonly webhookId: PersonalWebhookId;
  readonly topic: string;
  readonly status: NotificationDeliveryRecord["status"];
  readonly attempts: number;
  readonly lastError: string | null;
  readonly sentAt: string | null;
  readonly createdAt: string;
}

type Fail = StoreUnavailable;

export class PersonalWebhooksRepo extends Context.Service<
  PersonalWebhooksRepo,
  {
    /** Personal webhooks owned by `userId`, oldest first. */
    readonly listForUser: (
      userId: UserId,
    ) => Effect.Effect<ReadonlyArray<PersonalWebhookRecord>, Fail>;
    readonly findOwn: (
      userId: UserId,
      id: PersonalWebhookId,
    ) => Effect.Effect<Option.Option<PersonalWebhookRecord>, Fail>;
    readonly insert: (row: PersonalWebhookRecord) => Effect.Effect<PersonalWebhookRecord, Fail>;
    /** Stores name, url, workspaceFilterIds, topics, enabled and updatedAt; `None` if gone. */
    readonly update: (
      row: PersonalWebhookRecord,
    ) => Effect.Effect<Option.Option<PersonalWebhookRecord>, Fail>;
    /** `false` when the row did not exist for `userId`. */
    readonly remove: (userId: UserId, id: PersonalWebhookId) => Effect.Effect<boolean, Fail>;
    /** Enabled webhooks of `userId` matching `(workspaceId, topic)`, oldest first. */
    readonly enabledForUserTopicWorkspace: (
      userId: UserId,
      workspaceId: WorkspaceId,
      topic: string,
    ) => Effect.Effect<ReadonlyArray<PersonalWebhookRecord>, Fail>;
    /** Rotates `secretCiphertext` and sets/clears the previous secret grace pair. */
    readonly rotateSecret: (
      input: PersonalWebhookRotateSecretInput,
    ) => Effect.Effect<Option.Option<PersonalWebhookRecord>, Fail>;
    /** Clears `previousSecretCiphertext` and `previousSecretExpiresAt` immediately. */
    readonly expirePreviousSecret: (
      userId: UserId,
      id: PersonalWebhookId,
      updatedAt: string,
    ) => Effect.Effect<Option.Option<PersonalWebhookRecord>, Fail>;
    /** Sets `last_delivered_at`/`last_error`; a no-op when the row is gone. */
    readonly recordResult: (
      userId: UserId,
      id: PersonalWebhookId,
      result: WebhookDeliveryResult,
    ) => Effect.Effect<void, Fail>;
    /** 90-day personal delivery history from `notification_deliveries`, newest first. */
    readonly listDeliveriesForWebhook: (
      userId: UserId,
      id: PersonalWebhookId,
      page: WebhookDeliveryPageQuery,
    ) => Effect.Effect<ReadonlyArray<PersonalWebhookDeliveryRow>, Fail>;
    /** One personal delivery row belonging to `(userId, id)`. */
    readonly findDeliveryForWebhook: (
      userId: UserId,
      id: PersonalWebhookId,
      deliveryId: NotificationDeliveryId,
    ) => Effect.Effect<Option.Option<PersonalWebhookDeliveryRow>, Fail>;
  }
>()("@kvitbit/core/modules/notifications/personal-webhooks-repo/PersonalWebhooksRepo") {}

type Rows = ReadonlyMap<PersonalWebhookId, PersonalWebhookRecord>;

/** In-memory `PersonalWebhooksRepo` backed by `MemoryTables` (tests). */
export const PersonalWebhooksRepoMemory: Layer.Layer<PersonalWebhooksRepo, never, MemoryTables> =
  Layer.effect(
    PersonalWebhooksRepo,
    Effect.gen(function* () {
      const tables = yield* MemoryTables;
      const inbox = tables.collection(NotificationsTable);
      const deliveries = tables.collection(NotificationDeliveriesTable);
      const rows = yield* Ref.make<Rows>(new Map());
      return PersonalWebhooksRepo.of({
        listForUser: Effect.fn("PersonalWebhooksRepo.listForUser")((userId) =>
          rows.pipe(
            Ref.get,
            Effect.map((m) => ofUser(m, userId)),
          ),
        ),
        findOwn: Effect.fn("PersonalWebhooksRepo.findOwn")((userId, id) =>
          rows.pipe(
            Ref.get,
            Effect.map((m) => findIn(m, userId, id)),
          ),
        ),
        insert: Effect.fn("PersonalWebhooksRepo.insert")((row) =>
          Ref.update(rows, (m) => insertRow(m, row)).pipe(Effect.as(row)),
        ),
        update: Effect.fn("PersonalWebhooksRepo.update")((row) =>
          Ref.modify(rows, (m) => updateIn(m, row)),
        ),
        remove: Effect.fn("PersonalWebhooksRepo.remove")((userId, id) =>
          Ref.modify(rows, (m) => removeIn(m, userId, id)),
        ),
        enabledForUserTopicWorkspace: Effect.fn(
          "PersonalWebhooksRepo.enabledForUserTopicWorkspace",
        )((userId, workspaceId, topic) =>
          rows.pipe(
            Ref.get,
            Effect.map((m) => enabledMatching(m, userId, workspaceId, topic)),
          ),
        ),
        rotateSecret: Effect.fn("PersonalWebhooksRepo.rotateSecret")((input) =>
          Ref.modify(rows, (m) => rotateIn(m, input)),
        ),
        expirePreviousSecret: Effect.fn("PersonalWebhooksRepo.expirePreviousSecret")(
          (userId, id, updatedAt) => Ref.modify(rows, (m) => expireIn(m, userId, id, updatedAt)),
        ),
        recordResult: Effect.fn("PersonalWebhooksRepo.recordResult")((userId, id, result) =>
          Ref.update(rows, (m) => recordIn(m, userId, id, result)),
        ),
        ...deliveryOps(inbox, deliveries),
      });
    }),
  );

function oldestFirst(a: PersonalWebhookRecord, b: PersonalWebhookRecord) {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}

function insertRow(m: Rows, row: PersonalWebhookRecord): Rows {
  return new Map(m).set(row.id, row);
}

function ofUser(rows: Rows, userId: UserId) {
  return EffectArray.filter([...rows.values()], (r) => r.userId === userId).sort(oldestFirst);
}

function findIn(rows: Rows, userId: UserId, id: PersonalWebhookId) {
  return Option.filter(Option.fromNullishOr(rows.get(id)), (r) => r.userId === userId);
}

function matchesWorkspace(row: PersonalWebhookRecord, workspaceId: WorkspaceId): boolean {
  return row.workspaceFilterIds === null || row.workspaceFilterIds.includes(workspaceId);
}

function enabledMatching(
  m: Rows,
  userId: UserId,
  workspaceId: WorkspaceId,
  topic: string,
): ReadonlyArray<PersonalWebhookRecord> {
  return EffectArray.filter(
    ofUser(m, userId),
    (r) => r.enabled && r.topics.includes(topic) && matchesWorkspace(r, workspaceId),
  );
}

function updateIn(
  m: Rows,
  row: PersonalWebhookRecord,
): [Option.Option<PersonalWebhookRecord>, Rows] {
  const existing = findIn(m, row.userId, row.id);
  if (Option.isNone(existing)) return [Option.none(), m];
  const { name, url, workspaceFilterIds, topics, enabled, updatedAt } = row;
  const next: PersonalWebhookRecord = {
    ...existing.value,
    name,
    url,
    workspaceFilterIds,
    topics,
    enabled,
    updatedAt,
  };
  return [Option.some(next), new Map(m).set(row.id, next)];
}

function removeIn(m: Rows, userId: UserId, id: PersonalWebhookId): [boolean, Rows] {
  if (Option.isNone(findIn(m, userId, id))) return [false, m];
  const next = new Map(m);
  next.delete(id);
  return [true, next];
}

function rotateIn(
  m: Rows,
  input: PersonalWebhookRotateSecretInput,
): [Option.Option<PersonalWebhookRecord>, Rows] {
  const existing = findIn(m, input.userId, input.id);
  if (Option.isNone(existing)) return [Option.none(), m];
  const next: PersonalWebhookRecord = {
    ...existing.value,
    secretCiphertext: input.secretCiphertext,
    previousSecretCiphertext: input.previousSecretCiphertext,
    previousSecretExpiresAt: input.previousSecretExpiresAt,
    updatedAt: input.updatedAt,
  };
  return [Option.some(next), new Map(m).set(input.id, next)];
}

function expireIn(
  m: Rows,
  userId: UserId,
  id: PersonalWebhookId,
  updatedAt: string,
): [Option.Option<PersonalWebhookRecord>, Rows] {
  const existing = findIn(m, userId, id);
  if (Option.isNone(existing)) return [Option.none(), m];
  const next: PersonalWebhookRecord = {
    ...existing.value,
    previousSecretCiphertext: null,
    previousSecretExpiresAt: null,
    updatedAt,
  };
  return [Option.some(next), new Map(m).set(id, next)];
}

function recordIn(
  m: Rows,
  userId: UserId,
  id: PersonalWebhookId,
  result: WebhookDeliveryResult,
): Rows {
  const row = findIn(m, userId, id);
  if (Option.isNone(row)) return m;
  const next: PersonalWebhookRecord =
    result._tag === "Delivered"
      ? { ...row.value, lastDeliveredAt: result.at, lastError: null }
      : { ...row.value, lastError: result.error };
  return new Map(m).set(id, next);
}

function joinDeliveryRow(
  delivery: NotificationDeliveryRecord,
  notification: NotificationRecord,
  webhookId: PersonalWebhookId,
): PersonalWebhookDeliveryRow {
  return {
    id: delivery.id,
    workspaceId: delivery.workspaceId,
    notificationId: delivery.notificationId,
    alertEventId: notification.alertEventId,
    webhookId,
    topic: notification.topic,
    status: delivery.status,
    attempts: delivery.attempts,
    lastError: delivery.lastError,
    sentAt: delivery.sentAt,
    createdAt: delivery.createdAt,
  };
}

function deliveryOps(
  inbox: Collection<NotificationRecord>,
  deliveries: Collection<NotificationDeliveryRecord>,
): Pick<PersonalWebhooksRepo["Service"], "listDeliveriesForWebhook" | "findDeliveryForWebhook"> {
  return {
    listDeliveriesForWebhook: Effect.fn("PersonalWebhooksRepo.listDeliveriesForWebhook")(
      function* (userId, id, page) {
        const raw = yield* deliveries.listGlobal({});
        const joined: Array<PersonalWebhookDeliveryRow> = [];
        for (const d of raw) {
          if (d.target._tag !== "PersonalWebhook" || d.target.webhookId !== id) continue;
          if (d.status !== "sent" && d.status !== "failed") continue;
          if (!isAfterDeliveryCursor({ row: d, after: page.after })) continue;
          const found = yield* inbox.listGlobal({ where: { id: d.notificationId, userId } });
          const notification = found[0];
          if (notification !== undefined) joined.push(joinDeliveryRow(d, notification, id));
        }
        return EffectArray.take(
          joined.sort((a, b) => compareDeliveriesNewestFirst({ a, b })),
          page.limit,
        );
      },
    ),
    findDeliveryForWebhook: Effect.fn("PersonalWebhooksRepo.findDeliveryForWebhook")(
      function* (userId, id, deliveryId) {
        const raw = yield* deliveries.listGlobal({
          where: { id: deliveryId },
        });
        const d = raw[0];
        if (d === undefined || d.target._tag !== "PersonalWebhook" || d.target.webhookId !== id)
          return Option.none();
        const found = yield* inbox.listGlobal({ where: { id: d.notificationId, userId } });
        const notification = found[0];
        return notification === undefined
          ? Option.none()
          : Option.some(joinDeliveryRow(d, notification, id));
      },
    ),
  };
}
