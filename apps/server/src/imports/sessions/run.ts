/**
 * One run of an import session's worker (ADR 0019). A run settles what an earlier one left, then
 * writes pending items under a fresh `import_attempts` lease. A decision the member saves meanwhile
 * ends the run between two items, and the next run picks it up.
 */
import type { ImportPlan, PlanItem } from "@kvitbit/adapters/importers";
import { can, SuppressBusinessAlerts } from "@kvitbit/core";
import {
  Caller,
  type CoreError,
  type Forbidden,
  type MemberCaller,
  type Unavailable,
  type WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { encodeJson } from "../../persistence/codec";
import { col } from "../../persistence/table";
import { digest } from "../commit";
import { type Attempt, supervise } from "../coordinator";
import { makeDecide } from "./decide";
import { held, IDLE, invalidIssue, patchOf, unsupported, type Verdict } from "./issues";
import { type ItemPatch, type ItemRow, isClosed, isUnderSkipped, type SessionRow } from "./model";
import { makeRecords, type Records } from "./records";
import { type Settlement, settleSession } from "./settle";
import { openFiles, planOf } from "./sources";
import {
  applyPatches,
  database,
  makeSessionStore,
  newUuid,
  orUnavailable,
  type SessionStore,
} from "./store";

export interface ImportSessionWakeRef {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly wake: number;
}

export type StepResult =
  /** Nothing left for this wake: closed, waiting for the person, or taken over by a newer wake. */
  | { readonly _tag: "Done" }
  | { readonly _tag: "Again" }
  /** Another run may still commit. `lease` tells the next look whether that run is alive. */
  | { readonly _tag: "Wait"; readonly seconds: number; readonly lease: string };

const DONE: StepResult = { _tag: "Done" };
const AGAIN: StepResult = { _tag: "Again" };

/** Bounds the journal of one attempt; the next step continues with a new one. */
const ITEMS_PER_RUN = 250;
const LOOK_AGAIN_SECONDS = 3;

/** The member as they are now (rule I6), or null once they left the workspace. */
const currentCaller = Effect.fn("ImportSessions.caller")(
  function* (session: SessionRow) {
    const account = Caller.account({
      userId: session.userId,
      // `enter` reads only the membership of the user id.
      email: "",
      locale: session.locale,
      channel: session.channel,
    });
    return yield* (yield* Workspaces).enter(account, session.workspaceId, {
      scopes: "all",
      channel: session.channel,
    });
  },
  Effect.catchTags({
    NotFound: () => Effect.succeed(null),
    Forbidden: () => Effect.succeed(null),
  }),
);

export const hasGrants = ({
  caller,
  session,
}: {
  readonly caller: MemberCaller;
  readonly session: Pick<SessionRow, "grants">;
}): boolean => Arr.every(session.grants, (action) => can(caller, action));

/** Admits a run; null while another one of this session is live. */
const admitRun = Effect.fn("ImportSessions.admit")(function* (
  sql: SqlClient.SqlClient,
  session: SessionRow,
) {
  const attempt = { id: newUuid(), requestId: newUuid(), predecessor: null };
  return yield* sql<{ readonly lease: string }>`insert into import_attempts
 (id,workspace_id,user_id,handle,request_id,fingerprint,selection_digest,grants,provider,channel,state,
 generation,lease,report,session_id)
 values (${attempt.id},${session.workspaceId},${session.userId},${newUuid()},${attempt.requestId},
 ${digest(`session:${session.id}`)},${digest(encodeJson(session.include))},${encodeJson(session.grants)}::jsonb,
 ${session.provider},${session.channel},'running',1,now()+interval '5 minutes','[]'::jsonb,${session.id})
 returning ${sql.unsafe(col.instant("lease"))}`.pipe(
    Effect.map(Arr.map(({ lease }): Attempt => ({ ...attempt, lease }))),
    Effect.map((rows) => rows[0] ?? null),
    Effect.catch((error) =>
      error.reason._tag === "UniqueViolation" ? Effect.succeed(null) : Effect.fail(database()),
    ),
  );
});

interface RunContext {
  readonly store: SessionStore;
  readonly session: SessionRow;
  readonly caller: MemberCaller;
  readonly plan: ImportPlan;
  readonly items: Map<string, ItemRow>;
  readonly records: Records;
  readonly attempt: Attempt;
  /** The last item whose dependency was away. Its transaction rolled back, so it stays pending. */
  deferred: Unavailable | null;
}
type Log = Parameters<Parameters<typeof supervise>[1]>[0];

const remember = (items: Map<string, ItemRow>, key: string, change: ItemPatch) => {
  const item = items.get(key);
  if (item !== undefined) items.set(key, { ...item, ...change });
};

/** Marks the item as being saved, unless the member moved the session on meanwhile. */
const claim = Effect.fn("ImportSessions.claim")(function* (
  { store, session, items, attempt }: RunContext,
  key: string,
) {
  const change = { ...IDLE, outcome: "saving", attempt: attempt.id } as const;
  const claimed = yield* store.sql
    .withTransaction(
      Effect.gen(function* () {
        const current = yield* store.find(session.workspaceId, session.id, "lock");
        if (
          current === null ||
          (current.state !== "running" && current.state !== "checking") ||
          current.revision !== session.revision ||
          current.wake !== session.wake
        )
          return false;
        yield* store.advance(session.id, { state: "running", wake: false, revise: false });
        yield* store.patch(session.id, key, change);
        return true;
      }),
    )
    .pipe(orUnavailable);
  if (claimed) remember(items, key, change);
  return claimed;
});

const isLive = ({ store, attempt }: RunContext) =>
  store.sql`select id from import_attempts where id=${attempt.id} and generation=1
 and state='running' and lease>clock_timestamp()`.pipe(
    orUnavailable,
    Effect.map((rows) => rows.length > 0),
  );

/** Records the verdict only while the lease holds, so a late worker changes nothing. */
const settle = Effect.fn("ImportSessions.record")(function* (
  { store, session, items, attempt }: RunContext,
  key: string,
  change: ItemPatch,
) {
  const kept = yield* store.sql
    .withTransaction(
      Effect.gen(function* () {
        const live = yield* store.sql`select id from import_attempts where id=${attempt.id}
 and generation=1 and state='running' and lease>clock_timestamp() for update`;
        if (live.length === 0) return false;
        yield* store.patch(session.id, key, change);
        return true;
      }),
    )
    .pipe(orUnavailable);
  if (!kept) return yield* Effect.die("import_lease_lost");
  remember(items, key, change);
});

const BLOCKED: ItemPatch = { ...IDLE, outcome: "held", issue: null, decision: null };
const SKIPPED: ItemPatch = { ...BLOCKED, outcome: "skipped", recordId: null };
const RUN_AGAIN: ItemPatch = { ...BLOCKED, outcome: "pending" };

const parentOutcome = (items: ReadonlyMap<string, ItemRow>, item: PlanItem) =>
  item.parent === null ? undefined : items.get(item.parent)?.outcome;

/** Whether the item waits for a parent that is itself waiting for the person. */
const isBlocked = (items: ReadonlyMap<string, ItemRow>, item: PlanItem): boolean => {
  const outcome = parentOutcome(items, item);
  return outcome !== undefined && outcome !== "added" && outcome !== "matched";
};

const blockReason = {
  contact: "contact.rejected",
  document: "document.blocked",
  expense: "expense.blocked",
  payment: "document.blocked",
} as const;

const journalVerdict = (
  log: Log,
  item: PlanItem,
  ordinal: number,
  verdict: Verdict | { readonly _tag: "Blocked" },
) =>
  log.observe(
    verdict._tag === "Saved"
      ? {
          kind: item.kind,
          ordinal,
          disposition: "fulfilled",
          ...(verdict.outcome !== "added" && { effect: "matched" as const }),
        }
      : { kind: item.kind, ordinal, disposition: "blocked", reason: blockReason[item.kind] },
  );

/** A refusal that no step expected holds the item, unless the member lost a permission. */
const heldFor = Effect.fn("ImportSessions.heldFor")(function* (
  { session }: RunContext,
  item: PlanItem,
  error: Exclude<CoreError, { readonly _tag: "Unavailable" }>,
) {
  if (error._tag === "Forbidden") {
    const caller = yield* currentCaller(session);
    if (caller === null || !hasGrants({ caller, session })) return yield* error;
  }
  if (error._tag === "Invalid") return held(invalidIssue({ kind: item.kind, error }));
  return held(
    unsupported(error._tag === "Conflict" ? `conflict.${error.reason}` : "import.failed"),
  );
});

/**
 * A defect while saving one item. The transaction is over by now, so its proof is final; without
 * one the item is held and the rest goes on. The defect is not logged, as it can quote the file.
 */
const afterDefect = Effect.fn("ImportSessions.afterDefect")(function* (
  ctx: RunContext,
  item: PlanItem,
) {
  yield* Effect.logError("An import session item failed unexpectedly").pipe(
    Effect.annotateLogs({ attemptId: ctx.attempt.id, itemKind: item.kind }),
  );
  const parent = item.parent === null ? null : (ctx.items.get(item.parent) ?? null);
  const proof = yield* ctx.records.proof(ctx.records.keyOf(item, item.externalId, parent));
  return proof?.attempt === ctx.attempt.id && proof.record !== null
    ? ({ _tag: "Saved", outcome: "added", record: proof.record, alias: null } satisfies Verdict)
    : held(unsupported("import.failed"));
});

/** A dependency other than the database is away: this item waits and the others go on (I1). */
const defer = Effect.fn("ImportSessions.defer")(function* (
  ctx: RunContext,
  item: PlanItem,
  error: Unavailable,
) {
  if (error.dependency === "database") return yield* error;
  yield* settle(ctx, item.key, { ...IDLE, outcome: "pending" });
  ctx.deferred = error;
  return null;
});

const runItem = Effect.fn("ImportSessions.item")(function* (
  ctx: RunContext,
  log: Log,
  decide: ReturnType<typeof makeDecide>,
  item: PlanItem,
  ordinal: number,
) {
  const isSkipped = isUnderSkipped({ items: ctx.items, parent: item.parent });
  if (isSkipped || (item.problem === null && isBlocked(ctx.items, item))) {
    yield* settle(ctx, item.key, isSkipped ? SKIPPED : BLOCKED);
    return yield* journalVerdict(log, item, ordinal, { _tag: "Blocked" });
  }
  const verdict = yield* decide(item, ordinal).pipe(
    Effect.catchTags({
      Conflict: (error) => heldFor(ctx, item, error),
      Invalid: (error) => heldFor(ctx, item, error),
      NotFound: (error) => heldFor(ctx, item, error),
      Forbidden: (error) => heldFor(ctx, item, error),
      Unavailable: (error) => defer(ctx, item, error),
    }),
    Effect.catchDefect((defect) =>
      Effect.flatMap(isLive(ctx), (live) => (live ? afterDefect(ctx, item) : Effect.die(defect))),
    ),
  );
  log.write.current = undefined;
  if (verdict === null) return;
  yield* settle(ctx, item.key, patchOf(verdict));
  yield* journalVerdict(log, item, ordinal, verdict);
});

/** Stores which write is in flight before the journal opens it, so its proof can be found. */
const observeItem =
  (ctx: RunContext, log: Log, key: () => string | null) =>
  (event: Parameters<Log["observe"]>[0]) => {
    const current = key();
    if (event.effect !== "started" || event.key === undefined || current === null)
      return log.observe(event);
    const change = {
      operation: event.operation ?? null,
      identity: digest(event.key),
      ...(event.recordId !== undefined && { recordId: event.recordId }),
    };
    return Effect.andThen(
      ctx.store
        .patch(ctx.session.id, current, change)
        .pipe(Effect.tap(() => Effect.sync(() => remember(ctx.items, current, change)))),
      log.observe(event),
    );
  };

const runItems = Effect.fn("ImportSessions.run")(function* (ctx: RunContext, log: Log) {
  let active: string | null = null;
  const decide = makeDecide({
    caller: ctx.caller,
    session: ctx.session,
    plan: ctx.plan.items,
    items: ctx.items,
    records: ctx.records,
    observe: observeItem(ctx, log, () => active),
    fence: log.write,
    isLive: isLive(ctx),
  });
  let count = 0;
  for (const [ordinal, item] of ctx.plan.items.entries()) {
    if (ctx.items.get(item.key)?.outcome !== "pending") continue;
    if (parentOutcome(ctx.items, item) === "pending") continue;
    if (count >= ITEMS_PER_RUN || !(yield* claim(ctx, item.key))) return;
    active = item.key;
    yield* runItem(ctx, log, decide, item, ordinal);
    count += 1;
  }
  // Failing the run makes the workflow back off before it tries the dependency again.
  if (ctx.deferred !== null) return yield* ctx.deferred;
});

/**
 * What a decision about a parent means for items that reached the hold after it was judged. Without
 * this they would wait for an issue that no longer exists.
 */
const catchUp = (items: ReadonlyMap<string, ItemRow>) =>
  Arr.flatMap(
    Arr.fromIterable(items.values()),
    (item): ReadonlyArray<readonly [string, ItemPatch]> => {
      if (item.outcome !== "held" || item.parent === null) return [];
      if (isUnderSkipped({ items, parent: item.parent })) return [[item.key, SKIPPED]];
      const isWaiting = item.issue !== null || items.get(item.parent)?.outcome === "held";
      return isWaiting ? [] : [[item.key, RUN_AGAIN]];
    },
  );

/** After the last item: waits for the person, or closes when nothing is open (rule I7). */
const conclude = Effect.fn("ImportSessions.conclude")(function* (
  store: SessionStore,
  session: SessionRow,
) {
  return yield* store.sql
    .withTransaction(
      Effect.gen(function* () {
        const current = yield* store.find(session.workspaceId, session.id, "lock");
        if (current === null || isClosed(current.state)) return DONE;
        if (current.revision !== session.revision || current.wake !== session.wake) return AGAIN;
        const stored = yield* store.items(session.id);
        const changes = catchUp(stored);
        yield* Effect.forEach(changes, ([key, patch]) => store.patch(session.id, key, patch), {
          concurrency: 1,
          discard: true,
        });
        const items = Arr.fromIterable(applyPatches({ items: stored, changes }).values());
        if (Arr.some(items, ({ outcome }) => outcome === "pending" || outcome === "saving"))
          return AGAIN;
        const files = yield* store.files(session.id);
        const isOpen =
          Arr.some(items, ({ outcome }) => outcome === "held") ||
          Arr.some(files, ({ problem }) => problem !== null);
        if (isOpen)
          yield* store.advance(session.id, { state: "review", wake: false, revise: false });
        else yield* store.close([session.id], "completed");
        return DONE;
      }),
    )
    .pipe(orUnavailable);
});

const waitFor = Effect.fn("ImportSessions.wait")(function* (
  store: SessionStore,
  session: SessionRow,
  busy: Extract<Settlement, { _tag: "Busy" }>,
  seen: string | null,
) {
  // Every journal step renews the lease. One that has not moved since the last look belongs to a
  // run that is gone or stuck, and only its end proves what happened.
  const isStalled = busy.lease === seen;
  if (isStalled && busy.isSaving && session.state === "running")
    yield* store.setState(session.id, "checking");
  return {
    _tag: "Wait",
    lease: busy.lease,
    seconds: isStalled ? busy.remainingSeconds + 1 : LOOK_AGAIN_SECONDS,
  } satisfies StepResult;
});

/** Forgets rows the plan no longer has, unless the member changed the session since it was read. */
const dropMissing = Effect.fn("ImportSessions.dropMissing")(function* (
  store: SessionStore,
  session: SessionRow,
  plan: ImportPlan,
) {
  return yield* store.sql
    .withTransaction(
      Effect.gen(function* () {
        const current = yield* store.find(session.workspaceId, session.id, "lock");
        if (current?.revision !== session.revision || current.wake !== session.wake) return false;
        yield* store.dropMissing(session.id, plan.items);
        return true;
      }),
    )
    .pipe(orUnavailable);
});

const runPending = Effect.fn("ImportSessions.pending")(function* (
  store: SessionStore,
  session: SessionRow,
  caller: MemberCaller,
) {
  const items = yield* store.items(session.id);
  if (!Arr.some(Arr.fromIterable(items.values()), ({ outcome }) => outcome === "pending"))
    return yield* conclude(store, session);
  const sealed = yield* store.files(session.id);
  const files = yield* openFiles(session, sealed);
  const plan = planOf({ session, files, items });
  if (!(yield* dropMissing(store, session, plan))) return AGAIN;
  const attempt = yield* admitRun(store.sql, session);
  if (attempt === null)
    return { _tag: "Wait", seconds: LOOK_AGAIN_SECONDS, lease: "" } satisfies StepResult;
  const records = makeRecords({ store, caller, session });
  const ctx: RunContext = { store, session, caller, plan, items, records, attempt, deferred: null };
  yield* supervise({ sql: store.sql, caller, attempt, provider: session.provider }, (log) =>
    runItems(ctx, log),
  ).pipe(Effect.provideService(SuppressBusinessAlerts, true));
  return AGAIN;
});

/**
 * One step of the worker. Failing with `Unavailable` leaves the items pending or proved, so the
 * workflow may simply call it again. `seen` is the lease of the last `Wait`.
 */
export const stepSession = Effect.fn("ImportSessions.step")(function* (
  sql: SqlClient.SqlClient,
  ref: ImportSessionWakeRef,
  seen: string | null,
) {
  const store = makeSessionStore(sql);
  const found = yield* store.find(ref.workspaceId, ref.sessionId);
  if (found === null || isClosed(found.state) || found.wake !== ref.wake) return DONE;
  if (found.state === "review" || found.state === "paused") return DONE;
  const settlement = yield* settleSession(store, found);
  if (settlement._tag === "Busy") return yield* waitFor(store, found, settlement, seen);
  if (found.state === "abandoning") {
    yield* store.close([found.id], "abandoned");
    return DONE;
  }
  const caller = yield* currentCaller(found);
  if (caller === null || !hasGrants({ caller, session: found })) {
    yield* pause(store, found);
    return DONE;
  }
  return yield* runPending(store, found, caller).pipe(
    // Lost mid-run: the next step settles the item and pauses.
    Effect.catchTag("Forbidden", (_: Forbidden) => Effect.succeed(AGAIN)),
  );
});

/** Pauses unless the member acted since `session` was read. */
const pause = Effect.fn("ImportSessions.pause")(function* (
  store: SessionStore,
  session: SessionRow,
) {
  yield* store.sql`update import_sessions set state='paused',checked_at=null
 where id=${session.id} and revision=${session.revision} and state in ('running','checking')`.pipe(
    orUnavailable,
  );
});
