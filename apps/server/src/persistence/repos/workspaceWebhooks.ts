/**
 * `WebhooksRepo` over `workspace_webhooks` and `workspace_webhook_deliveries` (ADR-0011, ADR-0016).
 * Workspace configuration, outside `EXPORT_TABLES`: rows carry encrypted signing secrets and
 * bounded 30-day delivery logs. Every query is scoped by `workspace_id` (rule S7).
 */
import { WebhooksRepo } from "@kvitbit/core";
import { AlertEventId, WebhookDeliveryId, WebhookId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { asStringArray, decodeStored, decodeWorkspaceId, encodeJson, toPgArray } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow } from "../table";

type Repo = WebhooksRepo["Service"];
type WebhookRecord = Parameters<Repo["insert"]>[0];
type WebhookDeliveryRecord = Parameters<Repo["insertDelivery"]>[0];

export const WebhooksRepoSql: Layer.Layer<WebhooksRepo, never, SqlClient.SqlClient> = Layer.effect(
  WebhooksRepo,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return WebhooksRepo.of({
      ...webhookOps(sql),
      ...deliveryLogOps(sql),
    });
  }),
);

const text = decodeStored(Schema.String);
const nullableText = decodeStored(Schema.NullOr(Schema.String));
const bool = decodeStored(Schema.Boolean);
const int = decodeStored(Schema.Union([Schema.Finite, Schema.FiniteFromString]));
const nullableInt = decodeStored(
  Schema.NullOr(Schema.Union([Schema.Finite, Schema.FiniteFromString])),
);
const DeliveryLogStatus = Schema.Literals(["delivered", "failed", "rejected"]);

const COLUMNS = Arr.join(", ")([
  "id::text AS id",
  "workspace_id::text AS workspace_id",
  "name",
  "url",
  "secret_ciphertext",
  "previous_secret_ciphertext",
  col.instant("previous_secret_expires_at"),
  "topics::text[] AS topics",
  "enabled",
  col.instant("last_delivered_at"),
  "last_error",
  col.instant("created_at"),
  col.instant("updated_at"),
]);

const DELIVERY_COLUMNS = Arr.join(", ")([
  "id::text AS id",
  "workspace_id::text AS workspace_id",
  "webhook_id::text AS webhook_id",
  "alert_event_id::text AS alert_event_id",
  "event_id",
  "topic",
  "status",
  "http_status",
  "attempt",
  "duration_ms",
  "payload_json",
  "error",
  "redelivered_from_id::text AS redelivered_from_id",
  col.instant("delivered_at"),
  col.instant("created_at"),
]);

const decodeWebhook = (row: DbRow): WebhookRecord => ({
  id: WebhookId.make(text(row["id"])),
  workspaceId: decodeWorkspaceId(row["workspace_id"]),
  name: text(row["name"]),
  url: text(row["url"]),
  secretCiphertext: text(row["secret_ciphertext"]),
  previousSecretCiphertext: nullableText(row["previous_secret_ciphertext"] ?? null),
  previousSecretExpiresAt: nullableText(row["previous_secret_expires_at"] ?? null),
  topics: asStringArray(row["topics"]),
  enabled: bool(row["enabled"]),
  lastDeliveredAt: nullableText(row["last_delivered_at"] ?? null),
  lastError: nullableText(row["last_error"] ?? null),
  createdAt: text(row["created_at"]),
  updatedAt: text(row["updated_at"]),
});

const decodeDelivery = (row: DbRow): WebhookDeliveryRecord => {
  const alertEventId = nullableText(row["alert_event_id"] ?? null);
  const redeliveredFromId = nullableText(row["redelivered_from_id"] ?? null);
  return {
    id: WebhookDeliveryId.make(text(row["id"])),
    workspaceId: WorkspaceId.make(text(row["workspace_id"])),
    webhookId: WebhookId.make(text(row["webhook_id"])),
    alertEventId: alertEventId === null ? null : AlertEventId.make(alertEventId),
    eventId: text(row["event_id"]),
    topic: text(row["topic"]),
    status: decodeStored(DeliveryLogStatus)(row["status"]),
    httpStatus: nullableInt(row["http_status"] ?? null),
    attempt: int(row["attempt"]),
    durationMs: nullableInt(row["duration_ms"] ?? null),
    payloadJson: row["payload_json"],
    error: nullableText(row["error"] ?? null),
    redeliveredFromId:
      redeliveredFromId === null ? null : WebhookDeliveryId.make(redeliveredFromId),
    deliveredAt: nullableText(row["delivered_at"] ?? null),
    createdAt: text(row["created_at"]),
  };
};

const webhookOps = (
  sql: SqlClient.SqlClient,
): Pick<
  Repo,
  | "list"
  | "find"
  | "insert"
  | "update"
  | "remove"
  | "enabledForTopic"
  | "recordResult"
  | "rotateSecret"
  | "expirePreviousSecret"
> => {
  const columns = sql.unsafe(COLUMNS);
  const many = Effect.map(Arr.map(decodeWebhook));
  const one = Effect.map((rows: ReadonlyArray<DbRow>) => Arr.head(Arr.map(rows, decodeWebhook)));
  return {
    list: Effect.fn("WebhooksRepo.list")((workspaceId) =>
      sql<DbRow>`SELECT ${columns} FROM workspace_webhooks
        WHERE workspace_id = ${workspaceId}
        ORDER BY created_at, id`.pipe(many, unavailable),
    ),
    find: Effect.fn("WebhooksRepo.find")((workspaceId, id) =>
      sql<DbRow>`SELECT ${columns} FROM workspace_webhooks
        WHERE workspace_id = ${workspaceId} AND id = ${id}`.pipe(one, unavailable),
    ),
    insert: Effect.fn("WebhooksRepo.insert")((row) =>
      sql<DbRow>`INSERT INTO workspace_webhooks (
          id, workspace_id, name, url, secret_ciphertext, previous_secret_ciphertext,
          previous_secret_expires_at, topics, enabled, last_delivered_at, last_error,
          created_at, updated_at
        ) VALUES (
          ${row.id}, ${row.workspaceId}, ${row.name}, ${row.url}, ${row.secretCiphertext},
          ${row.previousSecretCiphertext}, ${row.previousSecretExpiresAt}::timestamptz,
          ${toPgArray(row.topics)}::text[], ${row.enabled}, NULL, NULL,
          ${row.createdAt}::timestamptz, ${row.updatedAt}::timestamptz
        )
        RETURNING ${columns}`.pipe(
        one,
        Effect.flatMap((stored) => stored.pipe(Effect.fromOption, Effect.orDie)),
        unavailable,
      ),
    ),
    update: Effect.fn("WebhooksRepo.update")((row) =>
      sql<DbRow>`UPDATE workspace_webhooks SET name = ${row.name}, url = ${row.url},
          topics = ${toPgArray(row.topics)}::text[], enabled = ${row.enabled},
          updated_at = ${row.updatedAt}::timestamptz
        WHERE workspace_id = ${row.workspaceId} AND id = ${row.id}
        RETURNING ${columns}`.pipe(one, unavailable),
    ),
    remove: Effect.fn("WebhooksRepo.remove")((workspaceId, id) =>
      sql<DbRow>`DELETE FROM workspace_webhooks
        WHERE workspace_id = ${workspaceId} AND id = ${id}
        RETURNING id`.pipe(
        Effect.map((rows) => rows.length > 0),
        unavailable,
      ),
    ),
    enabledForTopic: Effect.fn("WebhooksRepo.enabledForTopic")((workspaceId, topic) =>
      sql<DbRow>`SELECT ${columns} FROM workspace_webhooks
        WHERE workspace_id = ${workspaceId} AND enabled AND ${topic} = ANY(topics)
        ORDER BY created_at, id`.pipe(many, unavailable),
    ),
    recordResult: Effect.fn("WebhooksRepo.recordResult")((workspaceId, id, result) =>
      (result._tag === "Delivered"
        ? sql`UPDATE workspace_webhooks
            SET last_delivered_at = ${result.at}::timestamptz, last_error = NULL
            WHERE workspace_id = ${workspaceId} AND id = ${id}`
        : sql`UPDATE workspace_webhooks SET last_error = ${result.error}
            WHERE workspace_id = ${workspaceId} AND id = ${id}`
      ).pipe(Effect.asVoid, unavailable),
    ),
    rotateSecret: Effect.fn("WebhooksRepo.rotateSecret")((input) =>
      sql<DbRow>`UPDATE workspace_webhooks
        SET secret_ciphertext = ${input.secretCiphertext},
            previous_secret_ciphertext = ${input.previousSecretCiphertext},
            previous_secret_expires_at = ${input.previousSecretExpiresAt}::timestamptz,
            updated_at = ${input.updatedAt}::timestamptz
        WHERE workspace_id = ${input.workspaceId} AND id = ${input.id}
        RETURNING ${columns}`.pipe(one, unavailable),
    ),
    expirePreviousSecret: Effect.fn("WebhooksRepo.expirePreviousSecret")(
      (workspaceId, id, updatedAt) =>
        sql<DbRow>`UPDATE workspace_webhooks
          SET previous_secret_ciphertext = NULL,
              previous_secret_expires_at = NULL,
              updated_at = ${updatedAt}::timestamptz
          WHERE workspace_id = ${workspaceId} AND id = ${id}
          RETURNING ${columns}`.pipe(one, unavailable),
    ),
  };
};

const deliveryLogOps = (
  sql: SqlClient.SqlClient,
): Pick<Repo, "insertDelivery" | "listDeliveries" | "findDelivery"> => {
  const columns = sql.unsafe(DELIVERY_COLUMNS);
  const one = Effect.map((rows: ReadonlyArray<DbRow>) => Arr.head(Arr.map(rows, decodeDelivery)));
  const keyset = (after: readonly [string, string] | null) =>
    after === null
      ? sql``
      : sql`AND (created_at, id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`;
  return {
    insertDelivery: Effect.fn("WebhooksRepo.insertDelivery")((row) =>
      sql<DbRow>`INSERT INTO workspace_webhook_deliveries (
          id, workspace_id, webhook_id, alert_event_id, event_id, topic, status,
          http_status, attempt, duration_ms, payload_json, error, redelivered_from_id,
          delivered_at, created_at
        ) VALUES (
          ${row.id}, ${row.workspaceId}, ${row.webhookId}, ${row.alertEventId}, ${row.eventId},
          ${row.topic}, ${row.status}, ${row.httpStatus}, ${row.attempt}, ${row.durationMs},
          ${encodeJson(row.payloadJson)}::jsonb, ${row.error}, ${row.redeliveredFromId},
          ${row.deliveredAt}::timestamptz, ${row.createdAt}::timestamptz
        )
        RETURNING ${columns}`.pipe(
        one,
        Effect.flatMap((stored) => stored.pipe(Effect.fromOption, Effect.orDie)),
        unavailable,
      ),
    ),
    listDeliveries: Effect.fn("WebhooksRepo.listDeliveries")((workspaceId, webhookId, page) =>
      sql<DbRow>`SELECT ${columns} FROM workspace_webhook_deliveries
        WHERE workspace_id = ${workspaceId} AND webhook_id = ${webhookId}
        ${keyset(page.after)}
        ORDER BY created_at DESC, id DESC
        LIMIT ${page.limit}`.pipe(Effect.map(Arr.map(decodeDelivery)), unavailable),
    ),
    findDelivery: Effect.fn("WebhooksRepo.findDelivery")((workspaceId, webhookId, deliveryId) =>
      sql<DbRow>`SELECT ${columns} FROM workspace_webhook_deliveries
        WHERE workspace_id = ${workspaceId} AND webhook_id = ${webhookId} AND id = ${deliveryId}`.pipe(
        one,
        unavailable,
      ),
    ),
  };
};
