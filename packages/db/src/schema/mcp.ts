import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, pgTable, text, unique } from "drizzle-orm/pg-core";
import { user } from "./auth-user";
import { createdAt, id, instant, workspaceIdColumn } from "./columns";
import { workspaces } from "./workspaces";

/**
 * MCP Streamable HTTP sessions (ADR-0016). Bound to `(workspace_id, user_id, grant_id)` so a
 * session ID never authenticates by itself and cannot cross grants or tenants. Operational state
 * with a 24 h idle TTL; excluded from EXPORT_TABLES.
 */
export const mcpSessions = pgTable(
  "mcp_sessions",
  {
    id: text("id").primaryKey(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    grantId: text("grant_id").notNull(),
    protocolVersion: text("protocol_version").notNull(),
    streamGeneration: bigint("stream_generation", { mode: "number" }).notNull().default(0),
    lastSeenAt: instant("last_seen_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
    closedAt: instant("closed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("mcp_sessions_workspace_id_id_unique").on(t.workspaceId, t.id),
    index("mcp_sessions_expires_idx").on(t.expiresAt),
    index("mcp_sessions_grant_idx").on(t.workspaceId, t.grantId),
    check("mcp_sessions_stream_generation_nonnegative", sql`${t.streamGeneration} >= 0`),
  ],
);

/**
 * Resource URIs subscribed by an active MCP session (`resources/subscribe`, ADR-0016).
 * S7 composite FK cascades when the session is deleted or purged. Excluded from EXPORT_TABLES.
 */
export const mcpSubscriptions = pgTable(
  "mcp_subscriptions",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    uri: text("uri").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("mcp_subscriptions_workspace_id_id_unique").on(t.workspaceId, t.id),
    unique("mcp_subscriptions_session_uri_unique").on(t.workspaceId, t.sessionId, t.uri),
    index("mcp_subscriptions_workspace_uri_idx").on(t.workspaceId, t.uri),
    foreignKey({
      name: "mcp_subscriptions_session_fk",
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [mcpSessions.workspaceId, mcpSessions.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Append-only invalidation log backing `GET /mcp` SSE `Last-Event-ID` replay (ADR-0016).
 * Populated by deferred triggers only while the Workspace has at least one `mcp_subscriptions`
 * row. `user_id` is non-null for `kvitbit://notifications` so user A never sees user B's events.
 */
export const mcpResourceEvents = pgTable(
  "mcp_resource_events",
  {
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id"),
    uri: text("uri").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("mcp_resource_events_workspace_seq_idx").on(t.workspaceId, t.seq),
    index("mcp_resource_events_created_idx").on(t.createdAt),
  ],
);
