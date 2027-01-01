import { sql } from "drizzle-orm";
import {
  check,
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
import { user } from "./auth";
import { createdAt, id, instant, revision, updatedAt, workspaceIdColumn } from "./columns";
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
    // The import session this run belongs to (ADR 0019); null for one-shot imports.
    sessionId: uuid("session_id"),
  },
  (t) => [
    unique().on(t.workspaceId, t.id),
    index("import_attempts_session").on(t.sessionId).where(sql`${t.sessionId} is not null`),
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
    // Null for claims written before import sessions, which kept no record id.
    recordId: uuid("record_id"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.identity] }),
    uniqueIndex("import_commit").on(t.attempt, t.sequence),
  ],
);

/** A durable import owned by the member who started it (ADR 0019). */
export const importSessions = pgTable(
  "import_sessions",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    requestKey: text("request_key").notNull(),
    inputDigest: text("input_digest").notNull(),
    provider: text("provider").notNull(),
    channel: text("channel").notNull(),
    locale: text("locale").notNull(),
    include: jsonb("include").notNull(),
    grants: jsonb("grants").notNull(),
    state: text("state").notNull(),
    revision: revision(),
    /** Keys the workflow execution. It grows with every start, so a finished one never blocks. */
    wake: integer("wake").notNull().default(1),
    createdAt: createdAt(),
    /** Last member action or worker progress; expiry counts from it. */
    activeAt: createdAt("active_at"),
    checkedAt: instant("checked_at"),
    closedAt: instant("closed_at"),
    acknowledgedAt: instant("acknowledged_at"),
  },
  (t) => [
    unique("import_sessions_workspace_id_unique").on(t.workspaceId, t.id),
    unique("import_sessions_request_key").on(t.workspaceId, t.userId, t.requestKey),
    index("import_sessions_state").on(t.state, t.activeAt),
    index("import_sessions_closed").on(t.closedAt),
    check(
      "import_sessions_state_values",
      sql`${t.state} in ('running','checking','review','paused','abandoning','completed','abandoned','expired')`,
    ),
    check(
      "import_sessions_closed_state",
      sql`(${t.closedAt} is not null) = (${t.state} in ('completed','abandoned','expired'))`,
    ),
  ],
);

/** Source files sealed with `SecretBox`. The rows go in the transaction that closes the session. */
export const importSessionFiles = pgTable(
  "import_session_files",
  {
    id: id(),
    workspaceId: workspaceIdColumn(),
    sessionId: uuid("session_id").notNull(),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    format: text("format").notNull(),
    contents: text("contents").notNull(),
    problem: text("problem"),
    sealed: text("sealed").notNull(),
  },
  (t) => [
    foreignKey({
      name: "import_session_files_session_fk",
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [importSessions.workspaceId, importSessions.id],
    }).onDelete("cascade"),
    index("import_session_files_session").on(t.sessionId, t.position),
  ],
);

/** One source item. `label` names it in lists and is dropped once the record exists. */
export const importSessionItems = pgTable(
  "import_session_items",
  {
    workspaceId: workspaceIdColumn(),
    sessionId: uuid("session_id").notNull(),
    key: text("key").notNull(),
    position: integer("position").notNull(),
    kind: text("kind").notNull(),
    fileId: uuid("file_id").notNull(),
    parent: text("parent"),
    externalId: text("external_id").notNull(),
    outcome: text("outcome").notNull(),
    label: jsonb("label"),
    /** Corrections and match decisions; cleared when the session closes. */
    edits: jsonb("edits"),
    decision: jsonb("decision"),
    issue: jsonb("issue"),
    recordId: uuid("record_id"),
    /** A contact an older importer linked to the same source contact. */
    aliasId: uuid("alias_id"),
    /** The write in flight: its attempt, operation and `import_effects` identity. */
    attempt: uuid("attempt"),
    operation: text("operation"),
    identity: text("identity"),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.key] }),
    foreignKey({
      name: "import_session_items_session_fk",
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [importSessions.workspaceId, importSessions.id],
    }).onDelete("cascade"),
    index("import_session_items_order").on(t.sessionId, t.position),
    check(
      "import_session_items_outcome_values",
      sql`${t.outcome} in ('pending','saving','added','matched','already_recorded','skipped','held','not_imported')`,
    ),
  ],
);
