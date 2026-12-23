import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaceIdColumn } from "./columns";
import { workspaces } from "./workspaces";

/**
 * The Workspace change log (core-ports.md rule S8). Rows are written only by the deferred
 * `sync_record_change` constraint triggers in the migration (drizzle does not track triggers).
 * A watermark row is created by a Workspace's first change and its lock orders the commits.
 */
export const syncWatermarks = pgTable("sync_watermarks", {
  workspaceId: workspaceIdColumn()
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  /** Contentless invalidation version for Workspace views outside the entity change feed. */
  viewSeq: bigint("view_seq", { mode: "number" }).notNull().default(0),
  /** Highest `mcp_resource_events.seq` purged for this Workspace (ADR-0016 Last-Event-ID aging). */
  mcpPurgedSeq: bigint("mcp_purged_seq", { mode: "number" }).notNull().default(0),
});

/**
 * One entry per entity per committing transaction. The FK targets `sync_watermarks`, not
 * `workspaces`, so a commit takes no key-share lock on the Workspace row.
 */
export const syncChanges = pgTable(
  "sync_changes",
  {
    workspaceId: workspaceIdColumn(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    collection: text("collection").notNull(),
    entityId: uuid("entity_id").notNull(),
    op: text("op").notNull(),
    revision: integer("revision").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.seq] }),
    index("sync_changes_collection_seq_idx").on(t.workspaceId, t.collection, t.seq),
    foreignKey({
      name: "sync_changes_watermark_fk",
      columns: [t.workspaceId],
      foreignColumns: [syncWatermarks.workspaceId],
    }).onDelete("cascade"),
    check("sync_changes_op", sql`${t.op} in ('upsert', 'delete')`),
    check(
      "sync_changes_collection",
      sql`${t.collection} in ('contacts', 'priceListItems', 'expenses', 'documents', 'bankMovements')`,
    ),
  ],
);
