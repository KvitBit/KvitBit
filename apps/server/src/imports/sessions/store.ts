/**
 * SQL for import sessions. Every statement is scoped to the workspace. Member writes and the
 * worker lock the session row first, so a decision and a claim never interleave.
 */
import type { ImportInclude, PlanFile, PlanItem } from "@kvitbit/adapters/importers";
import {
  type Action,
  Forbidden,
  type MemberCaller,
  Unavailable,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import { decodeStored, encodeJson, StoredUuid } from "../../persistence/codec";
import { col, type DbRow } from "../../persistence/table";
import {
  encodeLabel,
  type ItemPatch,
  type ItemRow,
  patchColumns,
  type SessionRow,
  type SessionState,
  toItem,
  toSession,
} from "./model";

type Sql = SqlClient.SqlClient;

export const database = () => Unavailable.make({ dependency: "database" });

/** Any database failure as `Unavailable`; other errors keep their type. */
export const orUnavailable = <A, E, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, SqlError.SqlError> | Unavailable, R> =>
  Effect.mapError(self, withoutSqlError);
function withoutSqlError<E>(error: E): Exclude<E, SqlError.SqlError> | Unavailable;
function withoutSqlError<E>(error: E): E | Unavailable {
  return SqlError.isSqlError(error) ? database() : error;
}

/** A missing session and one of another member look the same (rule I6). */
export const denied = () => Forbidden.make({ action: "import.run" });

const OPEN_DAYS = 30;
/** How long a running session may be silent before a read starts its worker again. */
const QUIET_MINUTES = 2;

export const SESSION_COLUMNS = `id,workspace_id,user_id,provider,channel,locale,include,grants,input_digest,state,
 revision,wake,${col.instant("created_at")},${col.instant("active_at")},${col.instant("checked_at")},
 ${col.instant("closed_at")},
 to_char((active_at+interval '${OPEN_DAYS} days') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as open_until,
 (active_at<now()-interval '${QUIET_MINUTES} minutes') as quiet`;

const FileRow = Schema.Struct({
  id: StoredUuid,
  name: Schema.String,
  format: Schema.Literals([
    "fakturoid_xml",
    "fakturoid_invoices_csv",
    "pohoda_xml",
    "isdoc_xml",
    "contacts_csv",
    "vcard",
    "unknown",
  ]),
  contents: Schema.Literals(["contacts", "invoices", "expenses", "mixed", "unknown"]),
  problem: Schema.NullOr(Schema.Literals(["incomplete", "unrecognized", "empty"])),
  sealed: Schema.String,
});
export type FileRow = typeof FileRow.Type;
const decodeFile = decodeStored(FileRow);

const Summary = Schema.Struct({
  id: StoredUuid,
  total: Schema.Int,
  settled: Schema.Int,
  issues: Schema.Int,
});
const decodeSummary = decodeStored(Summary);

export interface NewSession {
  readonly caller: MemberCaller;
  readonly requestKey: string;
  readonly inputDigest: string;
  readonly provider: SessionRow["provider"];
  readonly include: ImportInclude;
  readonly grants: ReadonlyArray<Action>;
}

/** Items as rows for `jsonb_to_recordset`, which has no limit on the number of parameters. */
const itemRecords = (items: ReadonlyArray<PlanItem>, positions: ReadonlyMap<string, number>) =>
  encodeJson(
    Arr.map(items, (item) => ({
      key: item.key,
      position: positions.get(item.key) ?? 0,
      kind: item.kind,
      file_id: item.fileId,
      parent: item.parent,
      external_id: item.externalId,
      label: encodeLabel(item.label),
    })),
  );

const positionsOf = (items: ReadonlyArray<PlanItem>): ReadonlyMap<string, number> =>
  new Map(Arr.map(items, (item, index) => [item.key, index] as const));

const makeReads = (sql: Sql) => ({
  /** The member's own session. */
  own: Effect.fn("ImportSessions.own")(function* (
    caller: MemberCaller,
    id: string,
    lock: "lock" | "read" = "read",
  ) {
    if (!Schema.is(StoredUuid)(id)) return yield* denied();
    const [row] = yield* sql<DbRow>`select ${sql.unsafe(SESSION_COLUMNS)} from import_sessions
 where id=${id} and workspace_id=${caller.workspaceId} and user_id=${caller.userId}
 ${lock === "lock" ? sql`for update` : sql``}`.pipe(orUnavailable);
    return row === undefined ? yield* denied() : toSession(row);
  }),
  /** The worker's view of a session; null once it is purged. */
  find: Effect.fn("ImportSessions.find")(function* (
    workspaceId: WorkspaceId,
    id: string,
    lock: "lock" | "read" = "read",
  ) {
    const [row] = yield* sql<DbRow>`select ${sql.unsafe(SESSION_COLUMNS)} from import_sessions
 where id=${id} and workspace_id=${workspaceId} ${lock === "lock" ? sql`for update` : sql``}`.pipe(
      orUnavailable,
    );
    return row === undefined ? null : toSession(row);
  }),
  byRequestKey: Effect.fn("ImportSessions.byRequestKey")(function* (
    caller: MemberCaller,
    requestKey: string,
  ) {
    const [row] = yield* sql<DbRow>`select ${sql.unsafe(SESSION_COLUMNS)} from import_sessions
 where workspace_id=${caller.workspaceId} and user_id=${caller.userId} and request_key=${requestKey}`.pipe(
      orUnavailable,
    );
    return row === undefined ? null : toSession(row);
  }),
  /** Open sessions, and expired ones until the member has seen them. */
  listed: Effect.fn("ImportSessions.listed")(function* (caller: MemberCaller) {
    const rows = yield* sql<DbRow>`select ${sql.unsafe(SESSION_COLUMNS)} from import_sessions
 where workspace_id=${caller.workspaceId} and user_id=${caller.userId}
 and (closed_at is null or (state='expired' and acknowledged_at is null))
 order by created_at desc, id`.pipe(orUnavailable);
    return Arr.map(rows, toSession);
  }),
  summaries: Effect.fn("ImportSessions.summaries")(function* (ids: ReadonlyArray<string>) {
    if (ids.length === 0) return new Map<string, typeof Summary.Type>();
    const rows = yield* sql<DbRow>`select s.id,
 (select count(*)::int from import_session_items i where i.session_id=s.id) as total,
 (select count(*)::int from import_session_items i where i.session_id=s.id
   and i.outcome in ('added','matched','already_recorded','skipped')) as settled,
 (select count(*)::int from import_session_items i where i.session_id=s.id and i.issue is not null)
 +(select count(*)::int from import_session_files f where f.session_id=s.id and f.problem is not null) as issues
 from import_sessions s where ${sql.in("s.id", ids)}`.pipe(orUnavailable);
    return new Map(Arr.map(Arr.map(rows, decodeSummary), (row) => [row.id, row] as const));
  }),
  items: Effect.fn("ImportSessions.items")(function* (sessionId: string) {
    const rows =
      yield* sql<DbRow>`select key,position,kind,file_id,parent,outcome,record_id,alias_id,
 attempt,operation,identity,label,edits,decision,issue from import_session_items
 where session_id=${sessionId} order by position,key`.pipe(orUnavailable);
    return new Map(Arr.map(Arr.map(rows, toItem), (item) => [item.key, item] as const));
  }),
  files: Effect.fn("ImportSessions.files")(function* (sessionId: string) {
    const rows = yield* sql<DbRow>`select id,name,format,contents,problem,sealed
 from import_session_files where session_id=${sessionId} order by position,id`.pipe(orUnavailable);
    return Arr.map(rows, decodeFile);
  }),
});

const makeItemWrites = (sql: Sql) => {
  const patch = Effect.fn("ImportSessions.patch")(function* (
    sessionId: string,
    key: string,
    change: ItemPatch,
  ) {
    yield* sql`update import_session_items set ${sql.update({ ...patchColumns(change) })},updated_at=now()
 where session_id=${sessionId} and key=${key}`.pipe(orUnavailable);
  });
  /** Adds new source rows and refreshes the ones that have not settled. */
  const upsert = Effect.fn("ImportSessions.upsert")(function* (
    session: { readonly id: string; readonly workspaceId: string },
    items: ReadonlyArray<PlanItem>,
  ) {
    if (items.length === 0) return;
    yield* sql`insert into import_session_items
 (workspace_id,session_id,key,position,kind,file_id,parent,external_id,outcome,label)
 select ${session.workspaceId},${session.id},r.key,r.position,r.kind,r.file_id,r.parent,r.external_id,'pending',r.label
 from jsonb_to_recordset(${itemRecords(items, positionsOf(items))}::jsonb)
 as r(key text,position int,kind text,file_id uuid,parent text,external_id text,label jsonb)
 on conflict (session_id,key) do update set position=excluded.position,file_id=excluded.file_id,
 parent=excluded.parent,updated_at=now(),
 label=case when import_session_items.outcome in ('pending','held') then excluded.label
 else import_session_items.label end`.pipe(orUnavailable);
  });
  /** Drops rows the files no longer have, unless they settled or a save is in flight. */
  const dropMissing = Effect.fn("ImportSessions.dropMissing")(function* (
    sessionId: string,
    items: ReadonlyArray<PlanItem>,
  ) {
    yield* sql`delete from import_session_items where session_id=${sessionId}
 and outcome in ('pending','held') and key not in
 (select jsonb_array_elements_text(${encodeJson(Arr.map(items, ({ key }) => key))}::jsonb))`.pipe(
      orUnavailable,
    );
  });
  return { patch, upsert, dropMissing };
};

export interface SealedFile extends Pick<PlanFile, "id" | "format" | "contents" | "problem"> {
  readonly name: string;
  readonly sealed: string;
}

const makeSessionWrites = (sql: Sql) => ({
  insert: Effect.fn("ImportSessions.insert")(function* (session: NewSession, id: string) {
    const { caller } = session;
    const rows = yield* sql`insert into import_sessions
 (id,workspace_id,user_id,request_key,input_digest,provider,channel,locale,include,grants,state)
 values (${id},${caller.workspaceId},${caller.userId},${session.requestKey},${session.inputDigest},
 ${session.provider},${caller.channel},${caller.locale},${encodeJson(session.include)}::jsonb,
 ${encodeJson(session.grants)}::jsonb,'running')
 on conflict (workspace_id,user_id,request_key) do nothing returning id`.pipe(orUnavailable);
    return rows.length > 0;
  }),
  putFile: Effect.fn("ImportSessions.putFile")(function* (
    session: { readonly id: string; readonly workspaceId: string },
    file: SealedFile,
    position: number,
  ) {
    yield* sql`insert into import_session_files
 (id,workspace_id,session_id,position,name,format,contents,problem,sealed)
 values (${file.id},${session.workspaceId},${session.id},${position},${file.name},${file.format},
 ${file.contents},${file.problem},${file.sealed})
 on conflict (id) do update set name=excluded.name,format=excluded.format,contents=excluded.contents,
 problem=excluded.problem,sealed=excluded.sealed`.pipe(orUnavailable);
  }),
  /**
   * A member write: moves the session on and, with `wake`, keys a new worker. The caller holds the
   * row lock and has compared the revision.
   */
  advance: Effect.fn("ImportSessions.advance")(function* (
    sessionId: string,
    change: { readonly state: SessionState; readonly wake: boolean; readonly revise: boolean },
  ) {
    const [row] =
      yield* sql<DbRow>`update import_sessions set state=${change.state},active_at=now(),
 checked_at=${change.state === "checking" ? sql`checked_at` : sql`null`},
 revision=revision+${change.revise ? 1 : 0},wake=wake+${change.wake ? 1 : 0}
 where id=${sessionId} returning ${sql.unsafe(SESSION_COLUMNS)}`.pipe(orUnavailable);
    return row === undefined ? yield* denied() : toSession(row);
  }),
  setState: Effect.fn("ImportSessions.setState")(function* (
    sessionId: string,
    state: SessionState,
  ) {
    yield* sql`update import_sessions set state=${state},
 checked_at=${state === "checking" ? sql`now()` : sql`null`}
 where id=${sessionId} and closed_at is null`.pipe(orUnavailable);
  }),
  /**
   * Closes sessions and deletes their files in one transaction (rule I7). What the person decided
   * goes too; the labels of items without a new record stay until the purge.
   */
  close: Effect.fn("ImportSessions.close")(function* (
    ids: ReadonlyArray<string>,
    state: "completed" | "abandoned" | "expired",
  ) {
    if (ids.length === 0) return;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`update import_sessions set state=${state},closed_at=now(),checked_at=null,
 revision=revision+1 where ${sql.in("id", ids)} and closed_at is null`;
          yield* sql`update import_session_items set edits=null,decision=null,issue=null,attempt=null,
 operation=null,identity=null,updated_at=now(),
 outcome=case when outcome in ('pending','held','saving') then 'not_imported' else outcome end
 where ${sql.in("session_id", ids)}`;
          yield* sql`delete from import_session_files where ${sql.in("session_id", ids)}`;
        }),
      )
      .pipe(orUnavailable);
  }),
  acknowledge: Effect.fn("ImportSessions.acknowledge")(function* (sessionId: string) {
    yield* sql`update import_sessions set acknowledged_at=coalesce(acknowledged_at,now())
 where id=${sessionId}`.pipe(orUnavailable);
  }),
});

export const makeSessionStore = (sql: Sql) => {
  const writes = makeSessionWrites(sql);
  /** Closes sessions waiting for a person for too long. A running one never expires. */
  const expire = Effect.fn("ImportSessions.expire")(function* (caller?: MemberCaller) {
    const owner =
      caller === undefined
        ? sql``
        : sql`and workspace_id=${caller.workspaceId} and user_id=${caller.userId}`;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly id: string }>`select id from import_sessions
 where state in ('review','paused') and active_at<now()-${`${OPEN_DAYS} days`}::interval ${owner}
 order by id for update`;
          yield* writes.close(
            Arr.map(rows, ({ id }) => id),
            "expired",
          );
        }),
      )
      .pipe(orUnavailable);
  });
  return { ...makeReads(sql), ...makeItemWrites(sql), ...writes, expire, sql };
};
export type SessionStore = ReturnType<typeof makeSessionStore>;

export const newUuid = SecureRandom.uuidV7Unsafe;

/** The session's items after `changes`, for decisions that build on each other. */
export const applyPatches = ({
  items,
  changes,
}: {
  readonly items: ReadonlyMap<string, ItemRow>;
  readonly changes: ReadonlyArray<readonly [string, ItemPatch]>;
}): Map<string, ItemRow> => {
  const next = new Map(items);
  for (const [key, change] of changes) {
    const item = next.get(key);
    if (item !== undefined) next.set(key, { ...item, ...change });
  }
  return next;
};
