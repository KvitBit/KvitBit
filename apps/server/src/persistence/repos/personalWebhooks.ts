/**
 * `PersonalWebhooksRepo` over `personal_webhooks` and `notification_deliveries` (ADR-0016 §4).
 * Account-scoped (global table cascading on `auth.user(id)` deletion), outside `EXPORT_TABLES`.
 */
import {
  type PersonalWebhookDeliveryRow,
  type PersonalWebhookRecord,
  PersonalWebhooksRepo,
} from "@kvitbit/core";
import {
  AlertEventId,
  NotificationDeliveryId,
  NotificationDeliveryStatus,
  NotificationId,
  PersonalWebhookId,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { asStringArray, decodeStored, toPgArray } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow } from "../table";

type Repo = PersonalWebhooksRepo["Service"];

export const PersonalWebhooksRepoSql: Layer.Layer<
  PersonalWebhooksRepo,
  never,
  SqlClient.SqlClient
> = Layer.effect(
  PersonalWebhooksRepo,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return PersonalWebhooksRepo.of({
      ...personalWebhookOps(sql),
      ...personalDeliveryOps(sql),
    });
  }),
);

const text = decodeStored(Schema.String);
const nullableText = decodeStored(Schema.NullOr(Schema.String));
const bool = decodeStored(Schema.Boolean);
const int = decodeStored(Schema.Union([Schema.Finite, Schema.FiniteFromString]));

const COLUMNS = Arr.join(", ")([
  "id::text AS id",
  "user_id",
  "name",
  "url",
  "secret_ciphertext",
  "previous_secret_ciphertext",
  col.instant("previous_secret_expires_at"),
  "workspace_filter_ids::text[] AS workspace_filter_ids",
  "topics::text[] AS topics",
  "enabled",
  col.instant("last_delivered_at"),
  "last_error",
  col.instant("created_at"),
  col.instant("updated_at"),
]);

const DELIVERY_COLUMNS = Arr.join(", ")([
  "d.id::text AS id",
  "d.workspace_id::text AS workspace_id",
  "d.notification_id::text AS notification_id",
  "n.alert_event_id::text AS alert_event_id",
  "d.target_address AS webhook_id",
  "n.topic AS topic",
  "d.status AS status",
  "d.attempts AS attempts",
  "d.last_error AS last_error",
  "to_char(d.sent_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS sent_at",
  "to_char(d.created_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS created_at",
]);

const decodeWorkspaceFilter = (raw: DbRow[string]): ReadonlyArray<WorkspaceId> | null => {
  if (raw === null || raw === undefined) return null;
  return Arr.map(asStringArray(raw), (id) => WorkspaceId.make(id));
};

const encodeWorkspaceFilter = (sql: SqlClient.SqlClient, ids: ReadonlyArray<WorkspaceId> | null) =>
  ids === null ? sql`NULL` : sql`${toPgArray(ids)}::uuid[]`;

const decodePersonalWebhook = (row: DbRow): PersonalWebhookRecord => ({
  id: PersonalWebhookId.make(text(row["id"])),
  userId: UserId.make(text(row["user_id"])),
  name: text(row["name"]),
  url: text(row["url"]),
  secretCiphertext: text(row["secret_ciphertext"]),
  previousSecretCiphertext: nullableText(row["previous_secret_ciphertext"] ?? null),
  previousSecretExpiresAt: nullableText(row["previous_secret_expires_at"] ?? null),
  workspaceFilterIds: decodeWorkspaceFilter(row["workspace_filter_ids"] ?? null),
  topics: asStringArray(row["topics"]),
  enabled: bool(row["enabled"]),
  lastDeliveredAt: nullableText(row["last_delivered_at"] ?? null),
  lastError: nullableText(row["last_error"] ?? null),
  createdAt: text(row["created_at"]),
  updatedAt: text(row["updated_at"]),
});

const decodePersonalDelivery = (row: DbRow): PersonalWebhookDeliveryRow => ({
  id: NotificationDeliveryId.make(text(row["id"])),
  workspaceId: WorkspaceId.make(text(row["workspace_id"])),
  notificationId: NotificationId.make(text(row["notification_id"])),
  alertEventId: AlertEventId.make(text(row["alert_event_id"])),
  webhookId: PersonalWebhookId.make(text(row["webhook_id"])),
  topic: text(row["topic"]),
  status: decodeStored(NotificationDeliveryStatus)(row["status"]),
  attempts: int(row["attempts"]),
  lastError: nullableText(row["last_error"] ?? null),
  sentAt: nullableText(row["sent_at"] ?? null),
  createdAt: text(row["created_at"]),
});

const personalWebhookOps = (
  sql: SqlClient.SqlClient,
): Pick<
  Repo,
  | "listForUser"
  | "findOwn"
  | "insert"
  | "update"
  | "remove"
  | "enabledForUserTopicWorkspace"
  | "rotateSecret"
  | "expirePreviousSecret"
  | "recordResult"
> => {
  const columns = sql.unsafe(COLUMNS);
  const many = Effect.map(Arr.map(decodePersonalWebhook));
  const one = Effect.map((rows: ReadonlyArray<DbRow>) =>
    Arr.head(Arr.map(rows, decodePersonalWebhook)),
  );
  return {
    listForUser: Effect.fn("PersonalWebhooksRepo.listForUser")((userId) =>
      sql<DbRow>`SELECT ${columns} FROM personal_webhooks
        WHERE user_id = ${userId}
        ORDER BY created_at, id`.pipe(many, unavailable),
    ),
    findOwn: Effect.fn("PersonalWebhooksRepo.findOwn")((userId, id) =>
      sql<DbRow>`SELECT ${columns} FROM personal_webhooks
        WHERE user_id = ${userId} AND id = ${id}`.pipe(one, unavailable),
    ),
    insert: Effect.fn("PersonalWebhooksRepo.insert")((row) =>
      sql<DbRow>`INSERT INTO personal_webhooks (
          id, user_id, name, url, secret_ciphertext, previous_secret_ciphertext,
          previous_secret_expires_at, workspace_filter_ids, topics, enabled,
          last_delivered_at, last_error, created_at, updated_at
        ) VALUES (
          ${row.id}, ${row.userId}, ${row.name}, ${row.url}, ${row.secretCiphertext},
          ${row.previousSecretCiphertext}, ${row.previousSecretExpiresAt}::timestamptz,
          ${encodeWorkspaceFilter(sql, row.workspaceFilterIds)},
          ${toPgArray(row.topics)}::text[], ${row.enabled}, NULL, NULL,
          ${row.createdAt}::timestamptz, ${row.updatedAt}::timestamptz
        )
        RETURNING ${columns}`.pipe(
        one,
        Effect.flatMap((stored) => stored.pipe(Effect.fromOption, Effect.orDie)),
        unavailable,
      ),
    ),
    update: Effect.fn("PersonalWebhooksRepo.update")((row) =>
      sql<DbRow>`UPDATE personal_webhooks
        SET name = ${row.name},
            url = ${row.url},
            workspace_filter_ids = ${encodeWorkspaceFilter(sql, row.workspaceFilterIds)},
            topics = ${toPgArray(row.topics)}::text[],
            enabled = ${row.enabled},
            updated_at = ${row.updatedAt}::timestamptz
        WHERE user_id = ${row.userId} AND id = ${row.id}
        RETURNING ${columns}`.pipe(one, unavailable),
    ),
    remove: Effect.fn("PersonalWebhooksRepo.remove")((userId, id) =>
      sql<DbRow>`DELETE FROM personal_webhooks
        WHERE user_id = ${userId} AND id = ${id}
        RETURNING id`.pipe(
        Effect.map((rows) => rows.length > 0),
        unavailable,
      ),
    ),
    enabledForUserTopicWorkspace: Effect.fn("PersonalWebhooksRepo.enabledForUserTopicWorkspace")(
      (userId, workspaceId, topic) =>
        sql<DbRow>`SELECT ${columns} FROM personal_webhooks
          WHERE user_id = ${userId}
            AND enabled
            AND ${topic} = ANY(topics)
            AND (workspace_filter_ids IS NULL OR ${workspaceId}::uuid = ANY(workspace_filter_ids))
          ORDER BY created_at, id`.pipe(many, unavailable),
    ),
    rotateSecret: Effect.fn("PersonalWebhooksRepo.rotateSecret")((input) =>
      sql<DbRow>`UPDATE personal_webhooks
        SET secret_ciphertext = ${input.secretCiphertext},
            previous_secret_ciphertext = ${input.previousSecretCiphertext},
            previous_secret_expires_at = ${input.previousSecretExpiresAt}::timestamptz,
            updated_at = ${input.updatedAt}::timestamptz
        WHERE user_id = ${input.userId} AND id = ${input.id}
        RETURNING ${columns}`.pipe(one, unavailable),
    ),
    expirePreviousSecret: Effect.fn("PersonalWebhooksRepo.expirePreviousSecret")(
      (userId, id, updatedAt) =>
        sql<DbRow>`UPDATE personal_webhooks
          SET previous_secret_ciphertext = NULL,
              previous_secret_expires_at = NULL,
              updated_at = ${updatedAt}::timestamptz
          WHERE user_id = ${userId} AND id = ${id}
          RETURNING ${columns}`.pipe(one, unavailable),
    ),
    recordResult: Effect.fn("PersonalWebhooksRepo.recordResult")((userId, id, result) =>
      (result._tag === "Delivered"
        ? sql`UPDATE personal_webhooks
            SET last_delivered_at = ${result.at}::timestamptz, last_error = NULL
            WHERE user_id = ${userId} AND id = ${id}`
        : sql`UPDATE personal_webhooks SET last_error = ${result.error}
            WHERE user_id = ${userId} AND id = ${id}`
      ).pipe(Effect.asVoid, unavailable),
    ),
  };
};

const personalDeliveryOps = (
  sql: SqlClient.SqlClient,
): Pick<Repo, "listDeliveriesForWebhook" | "findDeliveryForWebhook"> => {
  const columns = sql.unsafe(DELIVERY_COLUMNS);
  const keyset = (after: readonly [string, string] | null) =>
    after === null
      ? sql``
      : sql`AND (d.created_at, d.id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`;
  return {
    listDeliveriesForWebhook: Effect.fn("PersonalWebhooksRepo.listDeliveriesForWebhook")(
      (userId, id, page) =>
        sql<DbRow>`SELECT ${columns}
          FROM notification_deliveries d
          INNER JOIN notifications n
            ON n.workspace_id = d.workspace_id AND n.id = d.notification_id
          WHERE d.channel = 'webhook'
            AND d.target_address = ${id}
            AND d.status IN ('sent', 'failed')
            AND n.user_id = ${userId}
            ${keyset(page.after)}
          ORDER BY d.created_at DESC, d.id DESC
          LIMIT ${page.limit}`.pipe(Effect.map(Arr.map(decodePersonalDelivery)), unavailable),
    ),
    findDeliveryForWebhook: Effect.fn("PersonalWebhooksRepo.findDeliveryForWebhook")(
      (userId, id, deliveryId) =>
        sql<DbRow>`SELECT ${columns}
          FROM notification_deliveries d
          INNER JOIN notifications n
            ON n.workspace_id = d.workspace_id AND n.id = d.notification_id
          WHERE d.channel = 'webhook'
            AND d.target_address = ${id}
            AND d.id = ${deliveryId}
            AND n.user_id = ${userId}`.pipe(
          Effect.map((rows) => Arr.head(Arr.map(rows, decodePersonalDelivery))),
          unavailable,
        ),
    ),
  };
};
