/**
 * `NotificationsRepo` over `alert_events`, `notifications`, `notification_deliveries` and
 * `notification_preferences` (ADR-0009). `alert_events` and `notifications` have no revision
 * column, so rows report revision 1; deliveries use theirs. Idempotent inserts use
 * ON CONFLICT DO NOTHING so a retry never aborts the host transaction.
 */
import { NotificationsModule, NotificationsRepo } from "@kvitbit/core";
import {
  AlertEventId,
  AlertEventStatus,
  AlertSeverity,
  DigestMode,
  NotFound,
  NotificationDeliveryId,
  NotificationDeliveryStatus,
  NotificationId,
  PersonalChannel,
  PersonalWebhookId,
  PushDeviceId,
  UserId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeStored, decodeWorkspaceId, encodeJson } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow } from "../table";

type Repo = NotificationsRepo["Service"];
type AlertEventRecord = Effect.Success<ReturnType<Repo["lockEvent"]>>;
type NotificationRecord = Effect.Success<ReturnType<Repo["getNotification"]>>;
type DeliveryRecord = Effect.Success<ReturnType<Repo["getDelivery"]>>;

const text = decodeStored(Schema.String);
const nullableText = decodeStored(Schema.NullOr(Schema.String));
const int = (value: DbRow[string]) => Number(value);
const nullableUser = (value: DbRow[string]) => {
  const v = nullableText(value ?? null);
  return v === null ? null : UserId.make(v);
};

const EVENT_COLUMNS = Arr.join(", ")([
  "id",
  "workspace_id",
  "topic",
  "severity",
  "actor_user_id",
  "params_json",
  "resource_type",
  "resource_id",
  "dedupe_key",
  "status",
  "workflow_attempt",
  col.instant("updated_at"),
  col.instant("created_at"),
]);

const decodeEvent = (row: DbRow): AlertEventRecord => ({
  id: AlertEventId.make(text(row["id"])),
  workspaceId: decodeWorkspaceId(row["workspace_id"]),
  revision: 1,
  topic: text(row["topic"]),
  severity: decodeStored(AlertSeverity)(row["severity"]),
  actorUserId: nullableUser(row["actor_user_id"]),
  params: row["params_json"],
  resourceType: nullableText(row["resource_type"] ?? null),
  resourceId: nullableText(row["resource_id"] ?? null),
  dedupeKey: text(row["dedupe_key"]),
  status: decodeStored(AlertEventStatus)(row["status"]),
  workflowAttempt: int(row["workflow_attempt"]),
  updatedAt: text(row["updated_at"]),
  createdAt: text(row["created_at"]),
});

const NOTIFICATION_COLUMNS = Arr.join(", ")([
  "id",
  "workspace_id",
  "alert_event_id",
  "user_id",
  "topic",
  "severity",
  "params_json",
  "resource_type",
  "resource_id",
  col.instant("read_at"),
  col.instant("archived_at"),
  "in_app_visible",
  col.instant("digested_at"),
  col.instant("created_at"),
]);

const decodeNotification = (row: DbRow): NotificationRecord => ({
  id: NotificationId.make(text(row["id"])),
  workspaceId: decodeWorkspaceId(row["workspace_id"]),
  revision: 1,
  alertEventId: AlertEventId.make(text(row["alert_event_id"])),
  userId: UserId.make(text(row["user_id"])),
  topic: text(row["topic"]),
  severity: decodeStored(AlertSeverity)(row["severity"]),
  params: row["params_json"],
  resourceType: nullableText(row["resource_type"] ?? null),
  resourceId: nullableText(row["resource_id"] ?? null),
  readAt: nullableText(row["read_at"] ?? null),
  archivedAt: nullableText(row["archived_at"] ?? null),
  inAppVisible: row["in_app_visible"] !== false,
  digestedAt: nullableText(row["digested_at"] ?? null),
  createdAt: text(row["created_at"]),
});

const DELIVERY_COLUMNS = Arr.join(", ")([
  "id",
  "workspace_id",
  "revision",
  "notification_id",
  "channel",
  "target_address",
  "target_email",
  "target_device_id::text AS target_device_id",
  "target_personal_webhook_id::text AS target_personal_webhook_id",
  "status",
  "delivery_status",
  "workflow_attempt",
  "idempotency_key",
  "attempts",
  "last_error",
  col.instant("deliver_after"),
  col.instant("sent_at"),
  col.instant("updated_at"),
  col.instant("created_at"),
]);

const DeliveryChannel = Schema.Literals(["email", "push", "webhook"]);

const decodeTarget = (row: DbRow): DeliveryRecord["target"] => {
  const deviceId = nullableText(row["target_device_id"] ?? null);
  if (deviceId !== null) return { _tag: "PushDevice", deviceId: PushDeviceId.make(deviceId) };
  const webhookId = nullableText(row["target_personal_webhook_id"] ?? null);
  if (webhookId !== null)
    return { _tag: "PersonalWebhook", webhookId: PersonalWebhookId.make(webhookId) };
  const email = nullableText(row["target_email"] ?? null);
  if (email !== null) return { _tag: "Email", address: email };
  // ADR-0013 expand fallback for rows written before typed target columns existed.
  const channel = decodeStored(DeliveryChannel)(row["channel"]);
  const address = text(row["target_address"]);
  if (channel === "push") return { _tag: "PushDevice", deviceId: PushDeviceId.make(address) };
  if (channel === "webhook")
    return { _tag: "PersonalWebhook", webhookId: PersonalWebhookId.make(address) };
  return { _tag: "Email", address };
};

const decodeDelivery = (row: DbRow): DeliveryRecord => ({
  id: NotificationDeliveryId.make(text(row["id"])),
  workspaceId: decodeWorkspaceId(row["workspace_id"]),
  revision: int(row["revision"]),
  notificationId: NotificationId.make(text(row["notification_id"])),
  target: decodeTarget(row),
  status: decodeStored(NotificationDeliveryStatus)(row["delivery_status"] ?? row["status"]),
  workflowAttempt: int(row["workflow_attempt"]),
  idempotencyKey: text(row["idempotency_key"]),
  attempts: int(row["attempts"]),
  lastError: nullableText(row["last_error"] ?? null),
  deliverAfter: nullableText(row["deliver_after"] ?? null),
  sentAt: nullableText(row["sent_at"] ?? null),
  updatedAt: text(row["updated_at"]),
  createdAt: text(row["created_at"]),
});

const notFound = (id: string) => NotFound.make({ entity: "Notification", id });

const single = <A>(rows: ReadonlyArray<A>, id: string) =>
  Arr.head(rows).pipe(
    Effect.fromOption,
    Effect.mapError(() => notFound(id)),
  );

export const NotificationsRepoSql: Layer.Layer<NotificationsRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    NotificationsRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return NotificationsRepo.of({
        ...eventOps(sql),
        ...inboxOps(sql),
        ...userInboxOps(sql),
        ...digestOps(sql),
        ...deliveryOps(sql),
      });
    }),
  );

const eventOps = (
  sql: SqlClient.SqlClient,
): Pick<Repo, "insertEvent" | "lockEvent" | "updateEvent" | "findStaleEvents" | "purgeBefore"> => {
  const events = sql.unsafe(EVENT_COLUMNS);
  return {
    insertEvent: Effect.fn("NotificationsRepo.insertEvent")((row) =>
      sql<DbRow>`
        INSERT INTO alert_events (id, workspace_id, topic, severity, actor_user_id, params_json,
          resource_type, resource_id, dedupe_key, status, workflow_attempt, updated_at, created_at)
        VALUES (${row.id}, ${row.workspaceId}, ${row.topic}, ${row.severity}, ${row.actorUserId},
          ${encodeJson(row.params)}::jsonb, ${row.resourceType}, ${row.resourceId}, ${row.dedupeKey},
          ${row.status}, ${row.workflowAttempt}, ${row.updatedAt}, ${row.createdAt})
        ON CONFLICT (workspace_id, dedupe_key) DO NOTHING
        RETURNING id
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        unavailable,
      ),
    ),
    lockEvent: Effect.fn("NotificationsRepo.lockEvent")((workspaceId, id) =>
      sql<DbRow>`SELECT ${events} FROM alert_events
        WHERE workspace_id = ${workspaceId} AND id = ${id} FOR UPDATE`.pipe(
        unavailable,
        Effect.flatMap((rows) => single(Arr.map(rows, decodeEvent), id)),
      ),
    ),
    updateEvent: Effect.fn("NotificationsRepo.updateEvent")((next) =>
      sql`UPDATE alert_events SET status = ${next.status}, updated_at = ${next.updatedAt}
        WHERE workspace_id = ${next.workspaceId} AND id = ${next.id}`.pipe(
        Effect.as(next),
        unavailable,
      ),
    ),
    findStaleEvents: Effect.fn("NotificationsRepo.findStaleEvents")((before) =>
      sql<DbRow>`SELECT ${events} FROM alert_events
        WHERE status IN ('pending', 'fanning_out') AND updated_at < ${before}
        ORDER BY updated_at`.pipe(Effect.map(Arr.map(decodeEvent)), unavailable),
    ),
    purgeBefore: Effect.fn("NotificationsRepo.purgeBefore")(function* (before) {
      // Deliveries cascade from notifications; notifications cascade from events.
      const inboxRows = yield* sql<DbRow>`DELETE FROM notifications
          WHERE created_at < ${before} RETURNING id`;
      const eventRows = yield* sql<DbRow>`DELETE FROM alert_events
          WHERE created_at < ${before} AND status IN ('fanned_out', 'failed') RETURNING id`;
      return inboxRows.length + eventRows.length;
    }, unavailable),
  };
};

const decodePreference = (row: DbRow) => ({
  userId: UserId.make(text(row["user_id"])),
  topic: text(row["topic"]),
  channel: decodeStored(PersonalChannel)(row["channel"]),
  enabled: row["enabled"] === true,
  digestMode: decodeStored(DigestMode)(row["digest_mode"]),
});

const inboxOps = (
  sql: SqlClient.SqlClient,
): Pick<Repo, "insertNotification" | "getNotification" | "preferences" | "setPreference"> => {
  const inbox = sql.unsafe(NOTIFICATION_COLUMNS);
  const findNotification = (userId: string, alertEventId: string) =>
    sql<DbRow>`SELECT ${inbox} FROM notifications
      WHERE user_id = ${userId} AND alert_event_id = ${alertEventId}`;
  return {
    insertNotification: Effect.fn("NotificationsRepo.insertNotification")(function* (row) {
      yield* sql`
          INSERT INTO notifications (id, workspace_id, alert_event_id, user_id, topic, severity,
            params_json, resource_type, resource_id, read_at, archived_at, in_app_visible,
            digested_at, created_at)
          VALUES (${row.id}, ${row.workspaceId}, ${row.alertEventId}, ${row.userId}, ${row.topic},
            ${row.severity}, ${encodeJson(row.params)}::jsonb, ${row.resourceType}, ${row.resourceId},
            ${row.readAt}, ${row.archivedAt}, ${row.inAppVisible}, ${row.digestedAt}, ${row.createdAt})
          ON CONFLICT (user_id, alert_event_id) DO NOTHING
        `;
      const rows = yield* findNotification(row.userId, row.alertEventId);
      return Arr.head(rows).pipe(
        Option.map(decodeNotification),
        Option.getOrElse(() => row),
      );
    }, unavailable),
    getNotification: Effect.fn("NotificationsRepo.getNotification")((workspaceId, id) =>
      sql<DbRow>`SELECT ${inbox} FROM notifications
        WHERE workspace_id = ${workspaceId} AND id = ${id}`.pipe(
        unavailable,
        Effect.flatMap((rows) => single(Arr.map(rows, decodeNotification), id)),
      ),
    ),
    preferences: Effect.fn("NotificationsRepo.preferences")((userIds, topic) =>
      userIds.length === 0
        ? Effect.succeed([])
        : sql<DbRow>`SELECT user_id, topic, channel, enabled, digest_mode
            FROM notification_preferences
            WHERE topic = ${topic} AND user_id IN ${sql.in([...userIds])}`.pipe(
            Effect.map(Arr.map(decodePreference)),
            unavailable,
          ),
    ),
    setPreference: Effect.fn("NotificationsRepo.setPreference")((p) =>
      sql`INSERT INTO notification_preferences (user_id, topic, channel, enabled, digest_mode)
        VALUES (${p.userId}, ${p.topic}, ${p.channel}, ${p.enabled}, ${p.digestMode})
        ON CONFLICT (user_id, topic, channel)
        DO UPDATE SET enabled = excluded.enabled, digest_mode = excluded.digest_mode,
          updated_at = now()`.pipe(Effect.asVoid, unavailable),
    ),
  };
};

const digestOps = (sql: SqlClient.SqlClient): Pick<Repo, "digestUsers" | "listSince"> => {
  const inbox = sql.unsafe(NOTIFICATION_COLUMNS);
  return {
    digestUsers: Effect.fn("NotificationsRepo.digestUsers")((mode) =>
      sql<DbRow>`SELECT DISTINCT user_id FROM notification_preferences
        WHERE channel = 'email' AND digest_mode = ${mode}`.pipe(
        Effect.map(Arr.map((row) => UserId.make(text(row["user_id"])))),
        unavailable,
      ),
    ),
    listSince: Effect.fn("NotificationsRepo.listSince")((userId, workspaceIds, since) =>
      workspaceIds.length === 0
        ? Effect.succeed([])
        : sql<DbRow>`SELECT ${inbox} FROM notifications
            WHERE user_id = ${userId} AND workspace_id IN ${sql.in([...workspaceIds])}
            AND created_at > ${since} ORDER BY created_at`.pipe(
            Effect.map(Arr.map(decodeNotification)),
            unavailable,
          ),
    ),
  };
};

const userInboxOps = (
  sql: SqlClient.SqlClient,
): Pick<
  Repo,
  "preferencesOfUser" | "listInbox" | "unreadSummary" | "findOwnNotification" | "markRead"
> => {
  const inbox = sql.unsafe(NOTIFICATION_COLUMNS);
  const unread = (unreadOnly: boolean) => (unreadOnly ? sql`AND read_at IS NULL` : sql``);
  const keyset = (after: readonly [string, string] | null) =>
    after === null
      ? sql``
      : sql`AND (created_at, id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`;
  return {
    preferencesOfUser: Effect.fn("NotificationsRepo.preferencesOfUser")((userId) =>
      sql<DbRow>`SELECT user_id, topic, channel, enabled, digest_mode
        FROM notification_preferences WHERE user_id = ${userId}`.pipe(
        Effect.map(Arr.map(decodePreference)),
        unavailable,
      ),
    ),
    listInbox: Effect.fn("NotificationsRepo.listInbox")((q) =>
      q.workspaceIds.length === 0
        ? Effect.succeed([])
        : sql<DbRow>`SELECT ${inbox} FROM notifications
            WHERE user_id = ${q.userId} AND workspace_id IN ${sql.in([...q.workspaceIds])}
            AND in_app_visible = true AND archived_at IS NULL
            ${unread(q.unreadOnly)} ${keyset(q.after)}
            ORDER BY created_at DESC, id DESC LIMIT ${q.limit}`.pipe(
            Effect.map(Arr.map(decodeNotification)),
            unavailable,
          ),
    ),
    unreadSummary: Effect.fn("NotificationsRepo.unreadSummary")((userId, workspaceIds) =>
      workspaceIds.length === 0
        ? Effect.succeed({ count: 0, newest: null })
        : sql<DbRow>`SELECT count(*)::int AS count, to_char(max(created_at) at time zone 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS newest
            FROM notifications WHERE user_id = ${userId} AND read_at IS NULL
            AND in_app_visible = true AND archived_at IS NULL
            AND workspace_id IN ${sql.in([...workspaceIds])}`.pipe(
            Effect.map((rows) => {
              const row = rows[0];
              return {
                count: row === undefined ? 0 : int(row["count"]),
                newest: row === undefined ? null : nullableText(row["newest"] ?? null),
              };
            }),
            unavailable,
          ),
    ),
    findOwnNotification: Effect.fn("NotificationsRepo.findOwnNotification")((userId, id) =>
      sql<DbRow>`SELECT ${inbox} FROM notifications WHERE user_id = ${userId} AND id = ${id}`.pipe(
        Effect.map((rows) => Option.map(Arr.head(rows), decodeNotification)),
        unavailable,
      ),
    ),
    markRead: Effect.fn("NotificationsRepo.markRead")((input) =>
      input.workspaceIds.length === 0
        ? Effect.succeed(0)
        : sql<DbRow>`UPDATE notifications SET read_at = ${input.at}
            WHERE user_id = ${input.userId} AND read_at IS NULL
            AND in_app_visible = true AND archived_at IS NULL
            AND workspace_id IN ${sql.in([...input.workspaceIds])}
            ${input.id === null ? sql`` : sql`AND id = ${input.id}`}
            RETURNING id`.pipe(
            Effect.map((rows) => rows.length),
            unavailable,
          ),
    ),
  };
};

const insertDeliveryOp = (
  sql: SqlClient.SqlClient,
  sends: ReturnType<SqlClient.SqlClient["unsafe"]>,
): Repo["insertDelivery"] =>
  Effect.fn("NotificationsRepo.insertDelivery")(function* (row) {
    const channel = NotificationsModule.deliveryChannel(row.target);
    const targetAddress = NotificationsModule.deliveryTargetKey(row.target);
    const targetEmail = row.target._tag === "Email" ? row.target.address : null;
    const targetDeviceId = row.target._tag === "PushDevice" ? row.target.deviceId : null;
    const targetPersonalWebhookId =
      row.target._tag === "PersonalWebhook" ? row.target.webhookId : null;
    // ADR-0013 expand dual-write: populate legacy channel/target_address/status alongside typed columns.
    yield* sql`
      INSERT INTO notification_deliveries (id, workspace_id, notification_id, channel,
        target_address, target_email, target_device_id, target_personal_webhook_id, status,
        delivery_status, workflow_attempt, idempotency_key, attempts, last_error, deliver_after,
        sent_at, updated_at, created_at)
      VALUES (${row.id}, ${row.workspaceId}, ${row.notificationId}, ${channel},
        ${targetAddress}, ${targetEmail}, ${targetDeviceId}::uuid,
        ${targetPersonalWebhookId}::uuid, ${row.status},
        ${row.status}::notification_delivery_status, ${row.workflowAttempt},
        ${row.idempotencyKey}, ${row.attempts}, ${row.lastError}, ${row.deliverAfter},
        ${row.sentAt}, ${row.updatedAt}, ${row.createdAt})
      ON CONFLICT (notification_id, channel, target_address) DO NOTHING
    `;
    const rows = yield* sql<DbRow>`SELECT ${sends} FROM notification_deliveries
      WHERE notification_id = ${row.notificationId} AND channel = ${channel}
        AND target_address = ${targetAddress}`;
    return Arr.head(rows).pipe(
      Option.map(decodeDelivery),
      Option.getOrElse(() => row),
    );
  }, unavailable);

const digestTrackingOps = (
  sql: SqlClient.SqlClient,
): Pick<Repo, "emailedAmong" | "markDigested"> => ({
  emailedAmong: Effect.fn("NotificationsRepo.emailedAmong")(function* (ids) {
    if (ids.length === 0) return [];
    const rows = yield* sql<DbRow>`SELECT notification_id AS id FROM notification_deliveries
        WHERE channel = 'email' AND notification_id IN ${sql.in([...ids])}
        UNION
        SELECT id FROM notifications
        WHERE digested_at IS NOT NULL AND id IN ${sql.in([...ids])}`.pipe(unavailable);
    return Arr.map(rows, (r) => NotificationId.make(text(r["id"])));
  }),
  markDigested: Effect.fn("NotificationsRepo.markDigested")(function* (ids, at) {
    if (ids.length === 0) return;
    yield* sql`UPDATE notifications SET digested_at = ${at}::timestamptz
        WHERE id IN ${sql.in([...ids])} AND digested_at IS NULL`.pipe(unavailable);
  }),
});

const deliveryOps = (
  sql: SqlClient.SqlClient,
): Pick<
  Repo,
  | "insertDelivery"
  | "lockDelivery"
  | "getDelivery"
  | "updateDelivery"
  | "deliveriesOfEvent"
  | "findStaleDeliveries"
  | "findDueDeferred"
  | "emailedAmong"
  | "markDigested"
> => {
  const sends = sql.unsafe(DELIVERY_COLUMNS);
  return {
    insertDelivery: insertDeliveryOp(sql, sends),
    lockDelivery: Effect.fn("NotificationsRepo.lockDelivery")((workspaceId, id) =>
      sql<DbRow>`SELECT ${sends} FROM notification_deliveries
        WHERE workspace_id = ${workspaceId} AND id = ${id} FOR UPDATE`.pipe(
        unavailable,
        Effect.flatMap((rows) => single(Arr.map(rows, decodeDelivery), id)),
      ),
    ),
    getDelivery: Effect.fn("NotificationsRepo.getDelivery")((workspaceId, id) =>
      sql<DbRow>`SELECT ${sends} FROM notification_deliveries
        WHERE workspace_id = ${workspaceId} AND id = ${id}`.pipe(
        unavailable,
        Effect.flatMap((rows) => single(Arr.map(rows, decodeDelivery), id)),
      ),
    ),
    updateDelivery: Effect.fn("NotificationsRepo.updateDelivery")((next) =>
      sql`UPDATE notification_deliveries SET status = ${next.status},
          delivery_status = ${next.status}::notification_delivery_status,
          attempts = ${next.attempts}, last_error = ${next.lastError}, sent_at = ${next.sentAt},
          deliver_after = ${next.deliverAfter},
          updated_at = ${next.updatedAt}, revision = revision + 1
        WHERE workspace_id = ${next.workspaceId} AND id = ${next.id}`.pipe(
        Effect.as({ ...next, revision: next.revision + 1 }),
        unavailable,
      ),
    ),
    deliveriesOfEvent: Effect.fn("NotificationsRepo.deliveriesOfEvent")(
      (workspaceId, alertEventId) =>
        sql<DbRow>`SELECT ${sends} FROM notification_deliveries
          WHERE workspace_id = ${workspaceId} AND notification_id IN (
            SELECT id FROM notifications
            WHERE workspace_id = ${workspaceId} AND alert_event_id = ${alertEventId})`.pipe(
          Effect.map(Arr.map(decodeDelivery)),
          unavailable,
        ),
    ),
    findStaleDeliveries: Effect.fn("NotificationsRepo.findStaleDeliveries")((before) =>
      sql<DbRow>`SELECT ${sends} FROM notification_deliveries
        WHERE delivery_status IN ('queued', 'sending') AND updated_at < ${before}
        ORDER BY updated_at`.pipe(Effect.map(Arr.map(decodeDelivery)), unavailable),
    ),
    findDueDeferred: Effect.fn("NotificationsRepo.findDueDeferred")((at) =>
      sql<DbRow>`SELECT ${sends} FROM notification_deliveries
        WHERE delivery_status = 'deferred' AND deliver_after <= ${at}
        ORDER BY deliver_after`.pipe(Effect.map(Arr.map(decodeDelivery)), unavailable),
    ),
    ...digestTrackingOps(sql),
  };
};
