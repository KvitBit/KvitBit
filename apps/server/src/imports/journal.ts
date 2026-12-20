import type {
  ImportBundle,
  ImportEvent,
  ImportFileInput,
  ImportInclude,
  ImportProviderId,
} from "@kvitbit/adapters/importers";
import { can } from "@kvitbit/core";
import {
  Action,
  Conflict,
  Forbidden,
  type MemberCaller,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import { compact } from "../http/conventions";
import { RequestLogContext } from "../logging/trace";
import { encodeJson, parseJson, StoredUuid } from "../persistence/codec";
import { col } from "../persistence/table";
import { digest, type WriteWitness } from "./commit";
import { type Evidence, type Failure, type State, summarize } from "./evidence";
import { expireAttempts, reconcileStop } from "./reconciliation";

export interface Input {
  provider: ImportProviderId;
  files: readonly ImportFileInput[];
  include?: ImportInclude;
  handle?: string;
  parserRejections?: number;
  predecessor?: string;
  selection?: readonly ImportEvent[];
  warnings?: ImportBundle["warnings"];
}
type Sql = SqlClient.SqlClient;
const uuid = SecureRandom.uuidV4Unsafe;
const valid = Schema.is(StoredUuid);
const conflict = () => Conflict.make({ reason: "idempotency_mismatch" });
const database = () => Unavailable.make({ dependency: "database" });
const db = <A>(op: Effect.Effect<A, SqlError.SqlError>) => Effect.mapError(op, database);
// Keep the source stable across selection changes, but bind each prepared
// handle to exactly the categories that the caller authorized.
const fingerprint = (input: Input) => digest(encodeJson([1, input.provider, input.files]));
const selectionDigest = (input: Input) =>
  digest(
    encodeJson(
      input.include ?? { contacts: true, documents: true, payments: true, expenses: true },
    ),
  );
const decodeGrants = parseJson(Schema.Array(Action));
const correction = Effect.fn("Import.correction")(function* (
  sql: Sql,
  caller: MemberCaller,
  input: Input,
) {
  const previous = input.predecessor;
  if (previous === undefined) return null;
  if (!valid(previous)) return yield* conflict();
  const [row] = yield* db(sql`select id from import_attempts where id=${previous}
    and user_id=${caller.userId} and workspace_id=${caller.workspaceId} and provider=${input.provider}
    and state in ('stopped','completed') and updated_at>now()-interval '30 days'`);
  if (row === undefined) return yield* conflict();
  // Reuse status accounting so only transaction proof, never the age of a
  // stopped attempt, can resolve a missing acknowledgement.
  const prior = yield* lookup(sql, caller, previous).pipe(
    Effect.catchTag("Forbidden", () => Effect.fail(conflict())),
  );
  if (prior.unknown !== 0 || prior.action === "reconcile") return yield* conflict();
  return previous;
});
export const prepare = Effect.fn("Import.prepare")(function* (
  sql: Sql,
  caller: MemberCaller,
  input: Input,
  grants: readonly Action[],
) {
  const handle = uuid();
  const previous = yield* correction(sql, caller, input);
  yield* db(sql`insert into import_attempts(id,workspace_id,user_id,handle,fingerprint,selection_digest,grants,provider,channel,state,predecessor)
 values(${uuid()},${caller.workspaceId},${caller.userId},${handle},${fingerprint(input)},${selectionDigest(input)},${encodeJson(grants)}::jsonb,${input.provider},${caller.channel},'prepared',${previous})`);
  return { handle };
});
const latestAttempt = (sql: Sql, caller: MemberCaller, input: Input) =>
  sql`select id from import_attempts where workspace_id=${caller.workspaceId} and user_id=${caller.userId}
    and fingerprint=${fingerprint(input)} and state in ('stopped','completed')
    and updated_at>now()-interval '30 days' order by updated_at desc,id limit 1`;

const admissionLineage = Effect.fn("Import.admissionLineage")(function* (
  sql: Sql,
  caller: MemberCaller,
  input: Input,
) {
  const [latest] = yield* db(sql<{ id: string }>`${latestAttempt(sql, caller, input)}`);
  if (latest !== undefined && latest.id !== input.predecessor)
    yield* correction(sql, caller, { ...input, predecessor: latest.id });
  const previous = yield* correction(sql, caller, input);
  return { previous, latestId: latest?.id ?? null };
});

export const admit = Effect.fn("Import.admit")(function* (
  sql: Sql,
  caller: MemberCaller,
  input: Input,
  grants: readonly Action[],
) {
  const handle = input.handle ?? (yield* prepare(sql, caller, input, grants)).handle;
  if (!valid(handle)) return yield* conflict();
  const { previous, latestId } = yield* admissionLineage(sql, caller, input);
  const requestId = (yield* RequestLogContext)?.requestId ?? uuid();
  yield* db(expireAttempts(sql, caller.workspaceId));
  const [row] = yield* sql<{
    id: string;
    predecessor: string | null;
  }>`with admitted as (update import_attempts a set report=${encodeJson(input.warnings ?? [])}::jsonb,request_id=${requestId},state='running',parser_rejections=${input.parserRejections ?? 0},
 generation=1,lease=now()+interval '5 minutes',updated_at=now(),channel=${caller.channel},
 predecessor=coalesce(a.predecessor,${latestId}::uuid)
 where handle=${handle} and workspace_id=${caller.workspaceId} and user_id=${caller.userId} and state='prepared'
 and (${latestAttempt(sql, caller, input)}) is not distinct from ${latestId}::uuid
 and predecessor is not distinct from ${previous}::uuid and fingerprint=${fingerprint(input)} and selection_digest=${selectionDigest(input)} and created_at>now()-interval '30 days'
 returning id,predecessor,workspace_id), selected as (
 insert into import_events(workspace_id,attempt,sequence,event)
 select workspace_id,id,position::int,step from admitted cross join
 jsonb_array_elements(${encodeJson(input.selection ?? [])}::jsonb) with ordinality as plan(step,position))
 select id,predecessor from admitted`.pipe(
    Effect.mapError((e) => (e.reason._tag === "UniqueViolation" ? conflict() : database())),
  );
  if (row === undefined) return yield* conflict();
  return { id: row.id, requestId, predecessor: row.predecessor };
});

interface Row {
  id: string;
  state: State;
  request_id: string | null;
  predecessor: string | null;
  grants: Action[];
  parser_rejections: number;
  updated_at: string;
  report: ImportBundle["warnings"] | null;
  failure: Failure | null;
}
export const lookup = Effect.fn("Import.lookup")(function* (
  sql: Sql,
  caller: MemberCaller,
  reference: string,
) {
  const denied = Forbidden.make({ action: "document.edit" });
  if (!valid(reference)) return yield* denied;
  yield* db(expireAttempts(sql, caller.workspaceId));
  const [row] =
    yield* db(sql<Row>`select id,state,request_id,predecessor,parser_rejections,report,grants,${sql.unsafe(col.instant("updated_at"))},failure
 from import_attempts where workspace_id=${caller.workspaceId} and user_id=${caller.userId}
 and updated_at>now()-interval '30 days' and (handle=${reference} or id=${reference} or request_id=${reference})`);
  if (row === undefined || Arr.some(decodeGrants(row.grants), (action) => !can(caller, action)))
    return yield* denied;
  const events = yield* db(sql<{
    event: Evidence;
    proved: boolean;
  }>`select e.event,(w.attempt is not null) as proved from import_events e
 left join import_effects w on w.attempt=e.attempt and w.sequence=e.sequence and w.workspace_id=e.workspace_id
 where e.attempt=${row.id} and e.workspace_id=${caller.workspaceId} order by e.sequence`);
  const last = events.at(-1)?.event;
  const decision =
    row.state === "unresolved" && last?.disposition === "stopped"
      ? yield* reconcileStop(sql, row.id, last)
      : undefined;
  const current = decision ?? row;
  // A prepared handle is a lookup credential, never a support reference.
  const supportReference = row.request_id ?? (yield* RequestLogContext)?.requestId ?? uuid();
  return summarize({
    meta: {
      state: current.state,
      reference: supportReference,
      parserRejections: row.parser_rejections,
      warnings: row.report ?? [],
      updatedAt: current.updated_at,
      ...compact({
        attemptId: row.request_id !== null ? row.id : undefined,
        predecessor: row.predecessor ?? undefined,
      }),
      ...current.failure,
    },
    events: Arr.map(events, ({ event, proved }) => ({ ...event, proved })),
  });
});
class ActiveWrite {
  current: WriteWitness | undefined;
}
interface JournalOptions {
  sql: Sql;
  caller: MemberCaller;
  id: string;
  selected?: number;
}
export const journal = ({ sql, caller, id, selected }: JournalOptions) => {
  let sequence = selected ?? 0;
  const write = new ActiveWrite();
  const observe = Effect.fn("Import.observe")(function* (event: ImportEvent) {
    const { kind, ordinal, disposition, operation, key, reason, retryAfterSeconds, created } =
      event;
    if (selected !== undefined && disposition === "pending") return;
    const identity = key !== undefined ? digest(key) : undefined;
    const effect = write.current?.fenced === true ? "rejected" : event.effect;
    sequence++;
    yield* append(
      sql,
      id,
      sequence,
      {
        kind,
        ordinal,
        disposition,
        operation,
        reason,
        effect,
        key: identity,
        retryAfterSeconds,
        created,
      },
      event.warning,
    );
    if (event.effect === "started" && identity !== undefined)
      write.current = { attempt: id, sequence, identity, operation, fenced: false };
    else if (write.current?.fenced !== true) write.current = undefined;
  });
  const finish = makeFinish({ sql, caller, id });
  return { observe, write, finish };
};

const makeFinish = ({ sql, caller, id }: JournalOptions) =>
  Effect.fn("Import.finish")(function* (failure?: Failure) {
    if (failure === undefined) {
      const progress = yield* lookup(sql, caller, id);
      if (progress.pending + progress.inProgress + progress.stopped + progress.unknown > 0)
        return yield* conflict();
    }
    const rows =
      yield* db(sql`update import_attempts set state=${failure !== undefined ? "stopped" : "completed"},updated_at=now(),
 failure=${encodeJson(failure ?? null)}::jsonb where id=${id} and state='running' and generation=1
 and lease>clock_timestamp() returning id`);
    if (rows.length === 0) return yield* conflict();
    return yield* lookup(sql, caller, id);
  });

const append = Effect.fn("Import.append")(function* (
  sql: Sql,
  id: string,
  sequence: number,
  event: ImportEvent,
  warning?: ImportBundle["warnings"][number],
) {
  const update =
    warning === undefined
      ? sql``
      : sql`,report=coalesce(report,'[]'::jsonb)||${encodeJson([warning])}::jsonb`;
  const rows =
    yield* db(sql`with live as (update import_attempts set updated_at=now(),lease=now()+interval '5 minutes' ${update}
 where id=${id} and generation=1 and state='running' and lease>clock_timestamp() returning workspace_id)
 insert into import_events(workspace_id,attempt,sequence,event)
 select workspace_id,${id},${sequence},${encodeJson(event)}::jsonb from live returning sequence`);
  if (rows.length === 0) return yield* Effect.die("import_lease_lost");
});
