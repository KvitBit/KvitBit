/**
 * Kvitbit-owned multi-tenant credential, ceremony, and rate-limit tables (ADR-0017).
 * Replaces Better Auth plugin/table hijacking (`auth.apikey`, `auth.oauth_consent` custom columns,
 * `auth.verification` prefixes, `auth.rate_limit` prefixes) under an ADR-0013 expand migration.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { oauthClient, user } from "./auth";
import { createdAt, instant, workspaceIdColumn } from "./columns";
import { accessMode } from "./enums";
import { workspaces } from "./workspaces";

/** Workspace-scoped API keys (`kvb_<id>_<secret>`), owned by Core `Credentials`. */
export const workspaceApiKeys = pgTable(
  "workspace_api_keys",
  {
    id: text("id").primaryKey(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    access: accessMode("access").notNull(),
    scopes: text("scopes").array().notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
    lastUsedAt: instant("last_used_at"),
    expiresAt: instant("expires_at"),
  },
  (t) => [
    uniqueIndex("workspace_api_keys_key_hash_unique").on(t.keyHash),
    index("workspace_api_keys_workspace_created_by_idx").on(t.workspaceId, t.createdBy),
    check("workspace_api_keys_scopes_nonempty", sql`cardinality(${t.scopes}) > 0`),
  ],
);

/**
 * Workspace-scoped MCP OAuth grants. `id` is passed as Better Auth's stock `reference_id` on
 * `auth.oauth_access_token` and `auth.oauth_refresh_token`.
 */
export const mcpWorkspaceGrants = pgTable(
  "mcp_workspace_grants",
  {
    id: text("id").primaryKey(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    access: accessMode("access").notNull(),
    scopes: text("scopes").array().notNull(),
    wireScopes: text("wire_scopes").array().notNull(),
    createdAt: createdAt(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
    lastUsedAt: instant("last_used_at"),
  },
  (t) => [
    uniqueIndex("mcp_workspace_grants_workspace_id_id_unique").on(t.workspaceId, t.id),
    uniqueIndex("mcp_workspace_grants_client_user_workspace_unique").on(
      t.clientId,
      t.userId,
      t.workspaceId,
    ),
    index("mcp_workspace_grants_workspace_user_idx").on(t.workspaceId, t.userId),
    check("mcp_workspace_grants_scopes_nonempty", sql`cardinality(${t.scopes}) > 0`),
  ],
);

/** Short-lived auth ceremonies (`cli_auth`, `oauth_mobile`, `oauth_consent`). */
export const authCeremonies = pgTable(
  "auth_ceremonies",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    payload: text("payload").notNull().default(""),
    expiresAt: instant("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("auth_ceremonies_kind_expires_at_idx").on(t.kind, t.expiresAt),
    check(
      "auth_ceremonies_kind_values",
      sql`${t.kind} in ('cli_auth', 'oauth_mobile', 'oauth_consent')`,
    ),
  ],
);

/** Sliding-window rate-limit buckets owned by Kvitbit (`email` and `edge`). */
export const rateLimitEvents = pgTable(
  "rate_limit_events",
  {
    scope: text("scope").notNull(),
    bucket: text("bucket").notNull(),
    count: integer("count").notNull(),
    windowStartMs: bigint("window_start_ms", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ name: "rate_limit_events_pkey", columns: [t.scope, t.bucket] }),
    index("rate_limit_events_window_idx").on(t.scope, t.windowStartMs),
    check("rate_limit_events_scope_values", sql`${t.scope} in ('email', 'edge')`),
    check("rate_limit_events_count_nonnegative", sql`${t.count} >= 0`),
  ],
);
