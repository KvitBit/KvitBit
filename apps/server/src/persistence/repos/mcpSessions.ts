/**
 * `McpSessionsRepo` (ADR-0016): Postgres and in-memory persistence for `mcp_sessions`,
 * `mcp_subscriptions`, and `mcp_resource_events`.
 *
 * Every session lookup binds `(id, workspace_id, user_id, grant_id)` so a session ID never
 * authenticates by itself and never crosses grants or tenants. Event replay filters
 * `(user_id IS NULL OR user_id = caller.userId)` so `kvitbit://notifications` stays isolated.
 */
import type { StoreUnavailable } from "@kvitbit/core/ports";
import { UserId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeStored, toPgArray } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow } from "../table";

export interface McpSessionOwner {
  readonly workspaceId: WorkspaceId;
  readonly userId: UserId;
  readonly grantId: string;
}

export interface McpSessionRecord {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly userId: UserId;
  readonly grantId: string;
  readonly protocolVersion: string;
  readonly streamGeneration: number;
  readonly lastSeenAt: string;
  readonly expiresAt: string;
  readonly closedAt: string | null;
  readonly createdAt: string;
}

export interface McpResourceEventRecord {
  readonly seq: number;
  readonly workspaceId: WorkspaceId;
  readonly userId: UserId | null;
  readonly uri: string;
  readonly createdAt: string;
}

export type McpSubscribeOutcome = "subscribed" | "cap_exceeded" | "session_closed";

export interface McpSessionsRepoService {
  readonly create: (input: {
    readonly id: string;
    readonly workspaceId: WorkspaceId;
    readonly userId: UserId;
    readonly grantId: string;
    readonly protocolVersion: string;
    readonly now: string;
    readonly expiresAt: string;
  }) => Effect.Effect<McpSessionRecord, StoreUnavailable>;
  readonly findActive: (
    id: string,
    owner: McpSessionOwner,
    now: string,
  ) => Effect.Effect<Option.Option<McpSessionRecord>, StoreUnavailable>;
  readonly touch: (
    workspaceId: WorkspaceId,
    id: string,
    now: string,
    expiresAt: string,
  ) => Effect.Effect<void, StoreUnavailable>;
  readonly openStream: (
    id: string,
    owner: McpSessionOwner,
    now: string,
    expiresAt: string,
  ) => Effect.Effect<Option.Option<number>, StoreUnavailable>;
  readonly isStreamCurrent: (
    id: string,
    owner: McpSessionOwner,
    generation: number,
    now: string,
  ) => Effect.Effect<boolean, StoreUnavailable>;
  readonly close: (
    id: string,
    owner: McpSessionOwner,
    at: string,
  ) => Effect.Effect<boolean, StoreUnavailable>;
  readonly subscribe: (input: {
    readonly id: string;
    readonly workspaceId: WorkspaceId;
    readonly sessionId: string;
    readonly uri: string;
    readonly maxSubscriptions: number;
    readonly now: string;
  }) => Effect.Effect<McpSubscribeOutcome, StoreUnavailable>;
  readonly unsubscribe: (
    workspaceId: WorkspaceId,
    sessionId: string,
    uri: string,
  ) => Effect.Effect<void, StoreUnavailable>;
  readonly listSubscriptions: (
    workspaceId: WorkspaceId,
    sessionId: string,
  ) => Effect.Effect<ReadonlyArray<string>, StoreUnavailable>;
  readonly latestEventSeq: (workspaceId: WorkspaceId) => Effect.Effect<number, StoreUnavailable>;
  readonly purgedEventSeq: (workspaceId: WorkspaceId) => Effect.Effect<number, StoreUnavailable>;
  readonly listEventsAfter: (input: {
    readonly workspaceId: WorkspaceId;
    readonly userId: UserId;
    readonly uris: ReadonlyArray<string>;
    readonly afterSeq: number;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<McpResourceEventRecord>, StoreUnavailable>;
  readonly purgeExpired: (
    sessionCutoff: string,
    eventCutoff: string,
  ) => Effect.Effect<{ readonly sessions: number; readonly events: number }, StoreUnavailable>;
}

export class McpSessionsRepo extends Context.Service<McpSessionsRepo, McpSessionsRepoService>()(
  "@kvitbit/server/persistence/repos/mcpSessions/McpSessionsRepo",
) {}

/** In-memory `McpSessionsRepo` + event emitter for unit tests and formal replay harnesses. */
export interface McpSessionsMemoryControl {
  readonly emitEvent: (input: {
    readonly workspaceId: WorkspaceId;
    readonly userId: UserId | null;
    readonly uri: string;
    readonly createdAt: string;
  }) => number;
  readonly purgeAllEventsBefore: (seq: number) => void;
}

export const McpSessionsRepoSql: Layer.Layer<McpSessionsRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    McpSessionsRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return McpSessionsRepo.of({
        ...sqlSessionOps(sql),
        ...sqlSubscriptionOps(sql),
        ...sqlEventOps(sql),
      });
    }),
  );

export const makeMcpSessionsRepoMemory = (): {
  readonly service: McpSessionsRepoService;
  readonly control: McpSessionsMemoryControl;
} => {
  const state: MemoryState = {
    sessions: new Map(),
    subs: new Map(),
    events: [],
    purgedSeq: new Map(),
    nextSeq: 0,
  };
  return {
    service: {
      ...memorySessionOps(state),
      ...memorySubscriptionOps(state),
      ...memoryEventOps(state),
    },
    control: memoryControl(state),
  };
};

const text = decodeStored(Schema.String);
const nullableText = decodeStored(Schema.NullOr(Schema.String));
const int = decodeStored(Schema.Union([Schema.Finite, Schema.FiniteFromString]));

const SESSION_COLUMNS = Arr.join(", ")([
  "id",
  "workspace_id::text AS workspace_id",
  "user_id",
  "grant_id",
  "protocol_version",
  "stream_generation::text AS stream_generation",
  col.instant("last_seen_at"),
  col.instant("expires_at"),
  col.instant("closed_at"),
  col.instant("created_at"),
]);

const EVENT_COLUMNS = Arr.join(", ")([
  "seq::text AS seq",
  "workspace_id::text AS workspace_id",
  "user_id",
  "uri",
  col.instant("created_at"),
]);

const decodeSession = (row: DbRow): McpSessionRecord => ({
  id: text(row["id"]),
  workspaceId: WorkspaceId.make(text(row["workspace_id"])),
  userId: UserId.make(text(row["user_id"])),
  grantId: text(row["grant_id"]),
  protocolVersion: text(row["protocol_version"]),
  streamGeneration: int(row["stream_generation"]),
  lastSeenAt: text(row["last_seen_at"]),
  expiresAt: text(row["expires_at"]),
  closedAt: nullableText(row["closed_at"] ?? null),
  createdAt: text(row["created_at"]),
});

const decodeEvent = (row: DbRow): McpResourceEventRecord => {
  const uid = nullableText(row["user_id"] ?? null);
  return {
    seq: int(row["seq"]),
    workspaceId: WorkspaceId.make(text(row["workspace_id"])),
    userId: uid === null ? null : UserId.make(uid),
    uri: text(row["uri"]),
    createdAt: text(row["created_at"]),
  };
};

const firstIntField = (rows: ReadonlyArray<DbRow>, field: string): Option.Option<number> =>
  Option.flatMap(Arr.head(rows), (row) => {
    const raw = row[field];
    return raw === null || raw === undefined ? Option.none() : Option.some(int(raw));
  });

const sqlSessionOps = (
  sql: SqlClient.SqlClient,
): Pick<
  McpSessionsRepoService,
  "create" | "findActive" | "touch" | "openStream" | "isStreamCurrent" | "close"
> => {
  const sessionCols = sql.unsafe(SESSION_COLUMNS);
  const oneSession = Effect.map((rows: ReadonlyArray<DbRow>) =>
    Arr.head(Arr.map(rows, decodeSession)),
  );
  return {
    create: Effect.fn("McpSessionsRepo.create")((input) =>
      sql<DbRow>`INSERT INTO mcp_sessions (
          id, workspace_id, user_id, grant_id, protocol_version, stream_generation,
          last_seen_at, expires_at, closed_at, created_at
        ) VALUES (
          ${input.id}, ${input.workspaceId}, ${input.userId}, ${input.grantId},
          ${input.protocolVersion}, 0, ${input.now}::timestamptz,
          ${input.expiresAt}::timestamptz, NULL, ${input.now}::timestamptz
        )
        RETURNING ${sessionCols}`.pipe(
        oneSession,
        Effect.flatMap((stored) => stored.pipe(Effect.fromOption, Effect.orDie)),
        unavailable,
      ),
    ),
    findActive: Effect.fn("McpSessionsRepo.findActive")((id, owner, now) =>
      sql<DbRow>`SELECT ${sessionCols} FROM mcp_sessions
        WHERE id = ${id}
          AND workspace_id = ${owner.workspaceId}
          AND user_id = ${owner.userId}
          AND grant_id = ${owner.grantId}
          AND closed_at IS NULL
          AND expires_at > ${now}::timestamptz`.pipe(oneSession, unavailable),
    ),
    touch: Effect.fn("McpSessionsRepo.touch")((workspaceId, id, now, expiresAt) =>
      sql`UPDATE mcp_sessions
        SET last_seen_at = ${now}::timestamptz, expires_at = ${expiresAt}::timestamptz
        WHERE workspace_id = ${workspaceId} AND id = ${id} AND closed_at IS NULL`.pipe(
        Effect.asVoid,
        unavailable,
      ),
    ),
    openStream: Effect.fn("McpSessionsRepo.openStream")((id, owner, now, expiresAt) =>
      sql<DbRow>`UPDATE mcp_sessions
        SET stream_generation = stream_generation + 1,
            last_seen_at = ${now}::timestamptz,
            expires_at = ${expiresAt}::timestamptz
        WHERE id = ${id}
          AND workspace_id = ${owner.workspaceId}
          AND user_id = ${owner.userId}
          AND grant_id = ${owner.grantId}
          AND closed_at IS NULL
          AND expires_at > ${now}::timestamptz
        RETURNING stream_generation::text AS stream_generation`.pipe(
        Effect.map((rows) => firstIntField(rows, "stream_generation")),
        unavailable,
      ),
    ),
    isStreamCurrent: Effect.fn("McpSessionsRepo.isStreamCurrent")((id, owner, generation, now) =>
      sql<DbRow>`SELECT 1 AS ok FROM mcp_sessions
        WHERE id = ${id}
          AND workspace_id = ${owner.workspaceId}
          AND user_id = ${owner.userId}
          AND grant_id = ${owner.grantId}
          AND closed_at IS NULL
          AND expires_at > ${now}::timestamptz
          AND stream_generation = ${generation}`.pipe(
        Effect.map((rows) => rows.length > 0),
        unavailable,
      ),
    ),
    close: Effect.fn("McpSessionsRepo.close")((id, owner, at) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const updated = yield* sql<DbRow>`UPDATE mcp_sessions
              SET closed_at = ${at}::timestamptz
              WHERE id = ${id}
                AND workspace_id = ${owner.workspaceId}
                AND user_id = ${owner.userId}
                AND grant_id = ${owner.grantId}
                AND closed_at IS NULL
              RETURNING id`;
            if (updated.length === 0) return false;
            yield* sql`DELETE FROM mcp_subscriptions
              WHERE workspace_id = ${owner.workspaceId} AND session_id = ${id}`;
            return true;
          }),
        )
        .pipe(unavailable),
    ),
  };
};

const sqlSubscriptionOps = (
  sql: SqlClient.SqlClient,
): Pick<McpSessionsRepoService, "subscribe" | "unsubscribe" | "listSubscriptions"> => ({
  subscribe: Effect.fn("McpSessionsRepo.subscribe")((input) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          // Lock the parent session row so concurrent subscribes serialize against the cap and DELETE /mcp.
          const lockedSession = yield* sql<DbRow>`SELECT id FROM mcp_sessions
            WHERE workspace_id = ${input.workspaceId}
              AND id = ${input.sessionId}
              AND closed_at IS NULL
              AND expires_at > ${input.now}::timestamptz
            FOR UPDATE`;
          if (lockedSession.length === 0) return "session_closed" satisfies McpSubscribeOutcome;
          const existing = yield* sql<DbRow>`SELECT 1 AS ok FROM mcp_subscriptions
            WHERE workspace_id = ${input.workspaceId}
              AND session_id = ${input.sessionId}
              AND uri = ${input.uri}`;
          if (existing.length > 0) return "subscribed" satisfies McpSubscribeOutcome;
          const counted = yield* sql<DbRow>`SELECT count(*)::int AS total
            FROM mcp_subscriptions
            WHERE workspace_id = ${input.workspaceId}
              AND session_id = ${input.sessionId}`;
          const total = Option.getOrElse(firstIntField(counted, "total"), () => 0);
          if (total >= input.maxSubscriptions) {
            return "cap_exceeded" satisfies McpSubscribeOutcome;
          }
          yield* sql`INSERT INTO mcp_subscriptions (id, workspace_id, session_id, uri, created_at)
            VALUES (${input.id}, ${input.workspaceId}, ${input.sessionId}, ${input.uri}, ${input.now}::timestamptz)
            ON CONFLICT (workspace_id, session_id, uri) DO NOTHING`;
          return "subscribed" satisfies McpSubscribeOutcome;
        }),
      )
      .pipe(unavailable),
  ),
  unsubscribe: Effect.fn("McpSessionsRepo.unsubscribe")((workspaceId, sessionId, uri) =>
    sql`DELETE FROM mcp_subscriptions
      WHERE workspace_id = ${workspaceId}
        AND session_id = ${sessionId}
        AND uri = ${uri}`.pipe(Effect.asVoid, unavailable),
  ),
  listSubscriptions: Effect.fn("McpSessionsRepo.listSubscriptions")((workspaceId, sessionId) =>
    sql<DbRow>`SELECT uri FROM mcp_subscriptions
      WHERE workspace_id = ${workspaceId} AND session_id = ${sessionId}
      ORDER BY created_at, uri`.pipe(Effect.map(Arr.map((row) => text(row["uri"]))), unavailable),
  ),
});

const sqlEventOps = (
  sql: SqlClient.SqlClient,
): Pick<
  McpSessionsRepoService,
  "latestEventSeq" | "purgedEventSeq" | "listEventsAfter" | "purgeExpired"
> => {
  const eventCols = sql.unsafe(EVENT_COLUMNS);
  return {
    latestEventSeq: Effect.fn("McpSessionsRepo.latestEventSeq")((workspaceId) =>
      sql<DbRow>`SELECT GREATEST(
          COALESCE((SELECT MAX(seq) FROM mcp_resource_events WHERE workspace_id = ${workspaceId}), 0),
          COALESCE((SELECT mcp_purged_seq FROM sync_watermarks WHERE workspace_id = ${workspaceId}), 0)
        )::text AS max_seq`.pipe(
        Effect.map((rows) => Option.getOrElse(firstIntField(rows, "max_seq"), () => 0)),
        unavailable,
      ),
    ),
    purgedEventSeq: Effect.fn("McpSessionsRepo.purgedEventSeq")((workspaceId) =>
      sql<DbRow>`SELECT COALESCE(
          (SELECT mcp_purged_seq FROM sync_watermarks WHERE workspace_id = ${workspaceId}),
          0
        )::text AS purged_seq`.pipe(
        Effect.map((rows) => Option.getOrElse(firstIntField(rows, "purged_seq"), () => 0)),
        unavailable,
      ),
    ),
    listEventsAfter: Effect.fn("McpSessionsRepo.listEventsAfter")((input) => {
      if (input.uris.length === 0) return Effect.succeed([]);
      return sql<DbRow>`SELECT ${eventCols} FROM mcp_resource_events
        WHERE workspace_id = ${input.workspaceId}
          AND seq > ${input.afterSeq}
          AND uri = ANY(${toPgArray(input.uris)}::text[])
          AND (user_id IS NULL OR user_id = ${input.userId})
        ORDER BY seq ASC
        LIMIT ${input.limit}`.pipe(Effect.map(Arr.map(decodeEvent)), unavailable);
    }),
    purgeExpired: Effect.fn("McpSessionsRepo.purgeExpired")(function* (sessionCutoff, eventCutoff) {
      const deletedSessions = yield* sql<DbRow>`DELETE FROM mcp_sessions
        WHERE expires_at <= ${sessionCutoff}::timestamptz
           OR (closed_at IS NOT NULL AND closed_at <= ${sessionCutoff}::timestamptz)
        RETURNING id`;
      // Advance sync_watermarks.mcp_purged_seq atomically with event deletion so Last-Event-ID
      // aging stays exact even when all events for a Workspace are purged.
      const deletedEvents = yield* sql.withTransaction(
        sql<DbRow>`WITH deleted AS (
            DELETE FROM mcp_resource_events
            WHERE created_at <= ${eventCutoff}::timestamptz
            RETURNING workspace_id, seq
          ),
          max_deleted AS (
            SELECT d.workspace_id, MAX(d.seq) AS max_seq
            FROM deleted d
            JOIN workspaces w ON w.id = d.workspace_id
            GROUP BY d.workspace_id
            ORDER BY d.workspace_id
          ),
          upserted AS (
            INSERT INTO sync_watermarks (workspace_id, seq, mcp_purged_seq)
            SELECT workspace_id, 0, max_seq FROM max_deleted
            ON CONFLICT (workspace_id) DO UPDATE
              SET mcp_purged_seq = GREATEST(sync_watermarks.mcp_purged_seq, EXCLUDED.mcp_purged_seq)
            RETURNING workspace_id
          )
          SELECT
            (SELECT COUNT(*)::int FROM deleted) AS total,
            (SELECT COUNT(*)::int FROM upserted) AS updated`,
      );
      return {
        sessions: deletedSessions.length,
        events: Option.getOrElse(firstIntField(deletedEvents, "total"), () => 0),
      };
    }, unavailable),
  };
};

interface MemoryState {
  readonly sessions: Map<string, McpSessionRecord>;
  readonly subs: Map<string, Set<string>>;
  events: Array<McpResourceEventRecord>;
  readonly purgedSeq: Map<WorkspaceId, number>;
  nextSeq: number;
}

const matchesOwner = (row: McpSessionRecord, owner: McpSessionOwner): boolean =>
  row.workspaceId === owner.workspaceId &&
  row.userId === owner.userId &&
  row.grantId === owner.grantId;

const isActiveRow = (
  row: McpSessionRecord | undefined,
  owner: McpSessionOwner,
  now: string,
): row is McpSessionRecord =>
  row !== undefined && matchesOwner(row, owner) && row.closedAt === null && row.expiresAt > now;

const isExpiredOrClosedBefore = (row: McpSessionRecord, cutoff: string): boolean => {
  if (row.expiresAt <= cutoff) return true;
  return row.closedAt !== null && row.closedAt <= cutoff;
};

const memorySessionOps = (
  state: MemoryState,
): Pick<
  McpSessionsRepoService,
  "create" | "findActive" | "touch" | "openStream" | "isStreamCurrent" | "close"
> => ({
  create: (input) =>
    Effect.sync(() => {
      const record: McpSessionRecord = {
        id: input.id,
        workspaceId: input.workspaceId,
        userId: input.userId,
        grantId: input.grantId,
        protocolVersion: input.protocolVersion,
        streamGeneration: 0,
        lastSeenAt: input.now,
        expiresAt: input.expiresAt,
        closedAt: null,
        createdAt: input.now,
      };
      state.sessions.set(input.id, record);
      return record;
    }),
  findActive: (id, owner, now) =>
    Effect.sync(() => {
      const row = state.sessions.get(id);
      return isActiveRow(row, owner, now) ? Option.some(row) : Option.none();
    }),
  touch: (workspaceId, id, now, expiresAt) =>
    Effect.sync(() => {
      const row = state.sessions.get(id);
      if (row !== undefined && row.workspaceId === workspaceId && row.closedAt === null) {
        state.sessions.set(id, { ...row, lastSeenAt: now, expiresAt });
      }
    }),
  openStream: (id, owner, now, expiresAt) =>
    Effect.sync(() => {
      const row = state.sessions.get(id);
      if (!isActiveRow(row, owner, now)) return Option.none();
      const nextGen = row.streamGeneration + 1;
      state.sessions.set(id, { ...row, streamGeneration: nextGen, lastSeenAt: now, expiresAt });
      return Option.some(nextGen);
    }),
  isStreamCurrent: (id, owner, generation, now) =>
    Effect.sync(() => {
      const row = state.sessions.get(id);
      return isActiveRow(row, owner, now) && row.streamGeneration === generation;
    }),
  close: (id, owner, at) =>
    Effect.sync(() => {
      const row = state.sessions.get(id);
      if (row === undefined || !matchesOwner(row, owner) || row.closedAt !== null) return false;
      state.sessions.set(id, { ...row, closedAt: at });
      state.subs.delete(id);
      return true;
    }),
});

const memorySubscriptionOps = (
  state: MemoryState,
): Pick<McpSessionsRepoService, "subscribe" | "unsubscribe" | "listSubscriptions"> => ({
  subscribe: (input) =>
    Effect.sync(() => {
      const session = state.sessions.get(input.sessionId);
      if (
        session === undefined ||
        session.workspaceId !== input.workspaceId ||
        session.closedAt !== null ||
        session.expiresAt <= input.now
      ) {
        return "session_closed" satisfies McpSubscribeOutcome;
      }
      const set = state.subs.get(input.sessionId) ?? new Set<string>();
      if (set.has(input.uri)) return "subscribed" satisfies McpSubscribeOutcome;
      if (set.size >= input.maxSubscriptions) return "cap_exceeded" satisfies McpSubscribeOutcome;
      set.add(input.uri);
      state.subs.set(input.sessionId, set);
      return "subscribed" satisfies McpSubscribeOutcome;
    }),
  unsubscribe: (_workspaceId, sessionId, uri) =>
    Effect.sync(() => {
      state.subs.get(sessionId)?.delete(uri);
    }),
  listSubscriptions: (_workspaceId, sessionId) =>
    Effect.sync(() => [...(state.subs.get(sessionId) ?? [])]),
});

const matchesEventFilter = (
  ev: McpResourceEventRecord,
  wanted: ReadonlySet<string>,
  workspaceId: WorkspaceId,
  userId: UserId,
  afterSeq: number,
): boolean => {
  if (ev.workspaceId !== workspaceId || ev.seq <= afterSeq) return false;
  if (!wanted.has(ev.uri)) return false;
  return ev.userId === null || ev.userId === userId;
};

const recordPurgedEvents = (
  purgedSeq: Map<WorkspaceId, number>,
  removed: ReadonlyArray<McpResourceEventRecord>,
): void => {
  for (const ev of removed) {
    const prev = purgedSeq.get(ev.workspaceId) ?? 0;
    if (ev.seq > prev) purgedSeq.set(ev.workspaceId, ev.seq);
  }
};

const memoryEventOps = (
  state: MemoryState,
): Pick<
  McpSessionsRepoService,
  "latestEventSeq" | "purgedEventSeq" | "listEventsAfter" | "purgeExpired"
> => ({
  latestEventSeq: (workspaceId) =>
    Effect.sync(() =>
      Arr.reduce(state.events, state.purgedSeq.get(workspaceId) ?? 0, (max, ev) =>
        ev.workspaceId === workspaceId && ev.seq > max ? ev.seq : max,
      ),
    ),
  purgedEventSeq: (workspaceId) => Effect.sync(() => state.purgedSeq.get(workspaceId) ?? 0),
  listEventsAfter: (input) =>
    Effect.sync(() => {
      const wanted = new Set(input.uris);
      const matched = Arr.filter(state.events, (ev) =>
        matchesEventFilter(ev, wanted, input.workspaceId, input.userId, input.afterSeq),
      );
      return Arr.take(matched, input.limit);
    }),
  purgeExpired: (sessionCutoff, eventCutoff) =>
    Effect.sync(() => {
      let removedSessions = 0;
      for (const [id, row] of state.sessions) {
        if (!isExpiredOrClosedBefore(row, sessionCutoff)) continue;
        state.sessions.delete(id);
        state.subs.delete(id);
        removedSessions += 1;
      }
      const removed = Arr.filter(state.events, (ev) => ev.createdAt <= eventCutoff);
      recordPurgedEvents(state.purgedSeq, removed);
      state.events = Arr.filter(state.events, (ev) => ev.createdAt > eventCutoff);
      return { sessions: removedSessions, events: removed.length };
    }),
});

const memoryControl = (state: MemoryState): McpSessionsMemoryControl => ({
  emitEvent: (input) => {
    state.nextSeq += 1;
    state.events.push({
      seq: state.nextSeq,
      workspaceId: input.workspaceId,
      userId: input.userId,
      uri: input.uri,
      createdAt: input.createdAt,
    });
    return state.nextSeq;
  },
  purgeAllEventsBefore: (seq) => {
    const removed = Arr.filter(state.events, (ev) => ev.seq < seq);
    recordPurgedEvents(state.purgedSeq, removed);
    state.events = Arr.filter(state.events, (ev) => ev.seq >= seq);
  },
});
