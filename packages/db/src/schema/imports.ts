import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, instant, workspaceIdColumn } from "./columns";
import { workspaces } from "./workspaces";

export const importAttempts = pgTable(
  "import_attempts",
  {
    id: id(),
    workspaceId: workspaceIdColumn(),
    userId: text("user_id").notNull(),
    handle: uuid("handle").notNull().unique(),
    requestId: uuid("request_id").unique(),
    predecessor: uuid("predecessor"),
    fingerprint: text("fingerprint").notNull(),
    selectionDigest: text("selection_digest").notNull(),
    grants: jsonb("grants").notNull(),
    provider: text("provider").notNull(),
    channel: text("channel").notNull(),
    state: text("state").notNull(),
    parserRejections: integer("parser_rejections").notNull().default(0),
    generation: integer("generation").notNull().default(0),
    lease: instant("lease"),
    createdAt: createdAt(),
    updatedAt: createdAt("updated_at"),
    report: jsonb("report"),
    failure: jsonb("failure"),
  },
  (t) => [
    unique().on(t.workspaceId, t.id),
    uniqueIndex("import_active")
      .on(t.workspaceId, t.fingerprint)
      .where(sql`state in ('running','unresolved')`),
    index("import_owner").on(t.workspaceId, t.userId, t.fingerprint),
    index("import_expiry").on(t.updatedAt),
  ],
);

export const importEvents = pgTable(
  "import_events",
  {
    workspaceId: workspaceIdColumn(),
    attempt: uuid("attempt").notNull(),
    sequence: integer("sequence").notNull(),
    event: jsonb("event").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.workspaceId, t.attempt],
      foreignColumns: [importAttempts.workspaceId, importAttempts.id],
    }).onDelete("cascade"),
    primaryKey({ columns: [t.attempt, t.sequence] }),
  ],
);

// These tombstones survive diagnostic deletion. A new claim after the replay TTL
// must never silently recreate the original record.
export const importEffects = pgTable(
  "import_effects",
  {
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    identity: text("identity").notNull(),
    attempt: uuid("attempt").notNull(),
    sequence: integer("sequence").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.identity] }),
    uniqueIndex("import_commit").on(t.attempt, t.sequence),
  ],
);
