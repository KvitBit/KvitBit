/**
 * `WebhooksRepo` over `workspace_webhooks` (ADR-0011). Workspace configuration, but outside
 * `EXPORT_TABLES`: the row carries the encrypted signing secret. Every query is scoped by
 * `workspace_id` (rule S7).
 */
import { WebhooksRepo } from "@kvitbit/core";
import { WebhookId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { asStringArray, decodeStored, decodeWorkspaceId, toPgArray } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow } from "../table";

type Repo = WebhooksRepo["Service"];
type WebhookRecord = Parameters<Repo["insert"]>[0];

const text = decodeStored(Schema.String);
const nullableText = decodeStored(Schema.NullOr(Schema.String));
const bool = decodeStored(Schema.Boolean);

const COLUMNS = Arr.join(", ")([
  "id::text AS id",
  "workspace_id::text AS workspace_id",
  "name",
  "url",
  "secret_ciphertext",
  "topics::text[] AS topics",
  "enabled",
  col.instant("last_delivered_at"),
  "last_error",
  col.instant("created_at"),
  col.instant("updated_at"),
]);

const decodeWebhook = (row: DbRow): WebhookRecord => ({
  id: WebhookId.make(text(row["id"])),
  workspaceId: decodeWorkspaceId(row["workspace_id"]),
  name: text(row["name"]),
  url: text(row["url"]),
  secretCiphertext: text(row["secret_ciphertext"]),
  topics: asStringArray(row["topics"]),
  enabled: bool(row["enabled"]),
  lastDeliveredAt: nullableText(row["last_delivered_at"] ?? null),
  lastError: nullableText(row["last_error"] ?? null),
  createdAt: text(row["created_at"]),
  updatedAt: text(row["updated_at"]),
});

export const WebhooksRepoSql: Layer.Layer<WebhooksRepo, never, SqlClient.SqlClient> = Layer.effect(
  WebhooksRepo,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = sql.unsafe(COLUMNS);
    const many = Effect.map(Arr.map(decodeWebhook));
    const one = Effect.map((rows: ReadonlyArray<DbRow>) => Arr.head(Arr.map(rows, decodeWebhook)));
    return WebhooksRepo.of({
      list: Effect.fn("WebhooksRepo.list")((workspaceId) =>
        sql<DbRow>`SELECT ${columns} FROM workspace_webhooks
          WHERE workspace_id = ${workspaceId}
          ORDER BY created_at, id`.pipe(many, unavailable),
      ),
      find: Effect.fn("WebhooksRepo.find")((workspaceId, id) =>
        sql<DbRow>`SELECT ${columns} FROM workspace_webhooks
          WHERE workspace_id = ${workspaceId} AND id = ${id}`.pipe(one, unavailable),
      ),
      insert: Effect.fn("WebhooksRepo.insert")((row: WebhookRecord) =>
        sql<DbRow>`INSERT INTO workspace_webhooks (id, workspace_id, name, url, secret_ciphertext,
            topics, enabled, last_delivered_at, last_error, created_at, updated_at)
          VALUES (${row.id}, ${row.workspaceId}, ${row.name}, ${row.url}, ${row.secretCiphertext},
            ${toPgArray(row.topics)}::text[], ${row.enabled}, NULL, NULL,
            ${row.createdAt}::timestamptz, ${row.updatedAt}::timestamptz)
          RETURNING ${columns}`.pipe(
          one,
          Effect.flatMap((stored) => stored.pipe(Effect.fromOption, Effect.orDie)),
          unavailable,
        ),
      ),
      update: Effect.fn("WebhooksRepo.update")((row: WebhookRecord) =>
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
    });
  }),
);
