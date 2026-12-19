/**
 * In-memory `CoreStore` for tests.
 *
 * - One semaphore serializes top-level transactions, which gives the row locks of
 *   `getForUpdate`/`lock`/`counters.lock` and the waiting of concurrent `requestLog.claim`s.
 * - Each transaction or savepoint is a frame carried in the fiber Context, so child fibers share
 *   it. A frame snapshots the state when it opens and restores it if it fails, dies or is
 *   interrupted. Sibling savepoints of one frame run one at a time.
 * - Every operation checks its frame and performs its reads and writes in one synchronous step,
 *   so concurrent child fibers never interleave between a check and a write.
 * - Defects, matching what SQL would do silently wrong: a write outside a transaction (rule C1),
 *   any use of a frame that has ended (or whose ancestor has), any use of a frame while one of
 *   its savepoints is open (a SQL statement there would be rolled back with the savepoint), and
 *   a transaction that ends while a savepoint it started is still open (that transaction then
 *   rolls back).
 * - The `number_reservations_document_fk` foreign key (`DEFERRABLE INITIALLY DEFERRED`):
 *   `reservations.tryReserve` of a free number is verified when the outermost transaction commits
 *   (so a single-insert issue can reserve before inserting its document row), and removing a
 *   document a reservation references is a defect, as Postgres aborts the transaction.
 * - The change log (rule S8): a write to a table with `CollectionDef.sync` touches its entity on
 *   the frame; touches move to the parent when a savepoint commits and are dropped on rollback,
 *   and the outermost commit appends one entry per touched entity (store/changeLog.ts).
 * Rows are treated as immutable values; never mutate a row after storing it. Audit entries are
 * stored as JSON, as the SQL table stores them.
 */

import type { NotFound as NotFoundError, WorkspaceId } from "@kvitbit/domain/contract";
import { AuditEntry, Conflict, NotFound } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type {
  Claim,
  CoreStoreService,
  CounterKey,
  RequestLogEntry,
  RequestScope,
  Reservation,
} from "./CoreStore";
import { CoreStore, UniqueViolation } from "./CoreStore";
import type { MemoryChangeLog, TouchBuffer } from "./changeLog";
import { makeChangeLog } from "./changeLog";
import { runQuery } from "./query";
import type { Collection, CollectionDef, Row, Scalar, UniqueConstraint } from "./tables";
import { MemoryTables } from "./tables";

export interface MemoryStore {
  readonly store: CoreStoreService;
  readonly tables: MemoryTables["Service"];
}

export const makeMemoryStore: Effect.Effect<MemoryStore> = Effect.sync(() => {
  const access = makeMemoryAccess();
  return {
    store: {
      transaction: access.transaction,
      afterCommit: access.afterCommit,
      ...makeMemoryNumbering(access),
      requestLog: makeMemoryRequestLog(access),
      audit: makeMemoryAudit(access),
      changes: access.changes,
    },
    tables: { collection: (definition) => makeMemoryCollection(access, definition) },
  };
});

/** The in-memory CoreStore and the MemoryTables that share its transactions. */
export const CoreStoreMemory: Layer.Layer<CoreStore | MemoryTables> = makeMemoryStore.pipe(
  Effect.map(({ store, tables }) =>
    Context.make(CoreStore, store).pipe(Context.add(MemoryTables, tables)),
  ),
  Layer.effectContext,
);

// Transactions and savepoints

interface Frame {
  readonly parent: Frame | null;
  open: boolean;
  /** Open savepoints directly under this frame (0 or 1: siblings serialize). */
  children: number;
  readonly savepoints: Semaphore.Semaphore;
  readonly afterCommit: Array<Effect.Effect<void>>;
  /** Locks are promoted to the parent when a savepoint commits. */
  readonly lockedCounters: Set<string>;
  /** Synced entities written in this frame (rule S8), promoted like `lockedCounters`. */
  readonly touched: TouchBuffer;
  /** Workspace projections changed in this frame, including writes outside the feed. */
  readonly viewTouched: Set<WorkspaceId>;
  /** Reservations inserted in this frame whose deferred document FK is checked on commit. */
  readonly deferredReservations: Array<Reservation>;
}

interface FrameResult<A> {
  readonly value: A;
  readonly frame: Frame;
}

interface MemoryTransactions {
  state: MemoryState;
  readonly lock: Semaphore.Semaphore;
  readonly currentFrame: Context.Reference<Frame | null>;
  /** Appended only by an outermost commit, so it is outside the state a rollback restores. */
  readonly changeLog: MemoryChangeLog;
}

interface MemoryAccess extends Pick<CoreStoreService, "transaction" | "afterCommit" | "changes"> {
  readonly read: <A, E>(
    operation: (state: MemoryState) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
  readonly write: <A, E>(
    name: string,
    operation: (state: MemoryState, frame: Frame) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
  readonly changeLog: MemoryChangeLog;
}

let instances = 0;

const makeMemoryAccess = (): MemoryAccess => {
  const transactions: MemoryTransactions = {
    state: emptyState(),
    lock: Semaphore.makeUnsafe(1),
    currentFrame: Context.Reference<Frame | null>(`kvitbit/core/MemoryStore/frame/${++instances}`, {
      defaultValue: () => null,
    }),
    changeLog: makeChangeLog(),
  };
  const write: MemoryAccess["write"] = (name, operation) =>
    writeState(transactions, name, operation);
  return {
    transaction: (effect) => transaction(transactions, effect),
    read: (operation) => readState(transactions, operation),
    write,
    afterCommit: (hook) =>
      write("afterCommit", (_, frame) => {
        frame.afterCommit.push(hook);
        return Effect.void;
      }),
    changes: {
      snapshot: (workspaceId, collections) =>
        readState(transactions, () =>
          Effect.succeed(transactions.changeLog.snapshot(workspaceId, collections)),
        ),
      watermark: (workspaceId, collections) =>
        readState(transactions, () =>
          Effect.succeed(transactions.changeLog.watermark(workspaceId, collections)),
        ),
      read: (workspaceId, range) =>
        readState(transactions, () =>
          Effect.succeed(transactions.changeLog.read(workspaceId, range)),
        ),
    },
    changeLog: transactions.changeLog,
  };
};

/** Whether this frame or an enclosing one holds the counter lock. */
const holdsCounter = (frame: Frame | null, key: string): boolean =>
  frame !== null && (frame.lockedCounters.has(key) || holdsCounter(frame.parent, key));

const transaction = <A, E, R>(transactions: MemoryTransactions, effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(transactions.currentFrame, (parent) =>
    parent === null
      ? runFrame(transactions, null, effect).pipe(
          transactions.lock.withPermits(1),
          Effect.flatMap(({ value, frame }) => Effect.as(drainAfterCommit(frame), value)),
        )
      : runFrame(transactions, parent, effect).pipe(
          parent.savepoints.withPermits(1),
          Effect.map(({ value }) => value),
        ),
  );

/** Outside a transaction, reads wait for the current one to commit or roll back. */
const readState = <A, E>(
  transactions: MemoryTransactions,
  operation: (state: MemoryState) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.flatMap(transactions.currentFrame, (frame) =>
    frame === null
      ? transactions.lock.withPermits(1)(Effect.suspend(() => operation(transactions.state)))
      : Effect.suspend(() => inFrame(frame, () => operation(transactions.state))),
  );

const writeState = <A, E>(
  transactions: MemoryTransactions,
  name: string,
  operation: (state: MemoryState, frame: Frame) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.flatMap(transactions.currentFrame, (frame) =>
    frame === null
      ? memoryDefect(`${name} outside a transaction (rule C1)`)
      : Effect.suspend(() => inFrame(frame, () => operation(transactions.state, frame))),
  );

/** Validate and run the operation in the same synchronous step. */
const inFrame = <A, E>(frame: Frame, operation: () => Effect.Effect<A, E>): Effect.Effect<A, E> => {
  const problem = frameProblem(frame);
  return problem === undefined ? operation() : memoryDefect(problem);
};

const chainOpen = (frame: Frame | null): boolean =>
  frame === null || (frame.open && chainOpen(frame.parent));

const frameProblem = (frame: Frame): string | undefined => {
  if (!chainOpen(frame)) return "used after its transaction ended";
  if (frame.children > 0) return "used from a transaction while one of its savepoints is open";
  return undefined;
};

/** Opening and closing are uninterruptible so an interruption cannot skip rollback. */
const runFrame = <A, E, R>(
  transactions: MemoryTransactions,
  parent: Frame | null,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<FrameResult<A>, E, R> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.suspend(() => {
      const problem = parent === null ? undefined : frameProblem(parent);
      if (problem !== undefined) return memoryDefect(problem);
      const frame = openFrame(parent);
      const snapshot = copyState(transactions.state);
      return restore(Effect.provideService(effect, transactions.currentFrame, frame)).pipe(
        Effect.exit,
        Effect.flatMap((exit) => closeFrame(transactions, frame, snapshot, exit)),
      );
    }),
  );

const openFrame = (parent: Frame | null): Frame => {
  const frame: Frame = {
    parent,
    open: true,
    children: 0,
    savepoints: Semaphore.makeUnsafe(1),
    afterCommit: [],
    lockedCounters: new Set(),
    touched: new Map(),
    viewTouched: new Set(),
    deferredReservations: [],
  };
  if (parent !== null) parent.children += 1;
  return frame;
};

const frameExit = <A, E>(frame: Frame, exit: Exit.Exit<A, E>): Exit.Exit<A, E> =>
  Exit.isSuccess(exit) && frame.children > 0
    ? Exit.die(new Error("CoreStore: transaction ended while one of its savepoints is open"))
    : exit;

const closeFrame = <A, E>(
  transactions: MemoryTransactions,
  frame: Frame,
  snapshot: MemoryState,
  bodyExit: Exit.Exit<A, E>,
): Effect.Effect<FrameResult<A>, E> => {
  const exit = frameExit(frame, bodyExit);
  const parent = frame.parent;
  const parentAlive = chainOpen(parent);
  frame.open = false;
  if (parent !== null) parent.children -= 1;
  if (!parentAlive) {
    // The enclosing transaction already rolled back. Leave the current state alone.
    return Exit.isSuccess(exit)
      ? memoryDefect("savepoint outlived its transaction")
      : Effect.failCause(exit.cause);
  }
  if (Exit.isFailure(exit)) {
    transactions.state = snapshot;
    return Effect.failCause(exit.cause);
  }
  if (parent === null) {
    const missing = missingReservationTarget(transactions.state, frame.deferredReservations);
    if (missing !== undefined) {
      transactions.state = snapshot;
      return memoryDefect(
        `number_reservations_document_fk: ${missing.number} reserved for document ${missing.documentId}, which has no row`,
      );
    }
  }
  commitFrame(transactions, frame, parent);
  return Effect.succeed({ value: exit.value, frame });
};

const missingReservationTarget = (
  state: MemoryState,
  reservations: ReadonlyArray<Reservation>,
): Reservation | undefined => {
  const docs = memoryTable(state, DOCUMENTS_TABLE);
  for (const reservation of reservations) {
    const document = docs.get(reservation.documentId);
    if (document === undefined || document.workspaceId !== reservation.workspaceId) {
      return reservation;
    }
  }
  return undefined;
};

const commitFrame = (
  transactions: MemoryTransactions,
  frame: Frame,
  parent: Frame | null,
): void => {
  if (parent !== null) {
    parent.afterCommit.push(...frame.afterCommit);
    for (const key of frame.lockedCounters) parent.lockedCounters.add(key);
    transactions.changeLog.promote(frame.touched, parent.touched);
    for (const workspaceId of frame.viewTouched) parent.viewTouched.add(workspaceId);
    parent.deferredReservations.push(...frame.deferredReservations);
    return;
  }
  const { state } = transactions;
  // A claim that was never completed is not committed.
  for (const [key, entry] of state.requestLog) {
    if (isPending(entry)) state.requestLog.delete(key);
  }
  transactions.changeLog.flush(frame.touched, (name) => state.tables.get(name));
  for (const workspaceId of frame.viewTouched) transactions.changeLog.bumpView(workspaceId);
};

const drainAfterCommit = (frame: Frame) =>
  Effect.uninterruptible(
    Effect.forEach(
      frame.afterCommit,
      (hook) =>
        hook.pipe(
          Effect.exit,
          Effect.flatMap((exit) => {
            if (Exit.isSuccess(exit)) return Effect.void;
            return Effect.logError("CoreStore.afterCommit failed", Cause.pretty(exit.cause));
          }),
        ),
      { discard: true, concurrency: 1 },
    ),
  );

// Collection operations

interface MemoryCollection<A extends Row> {
  readonly definition: CollectionDef<A>;
  readonly checkedRow: (row: Row) => A;
  /** Records the write of `row` for the change log (rule S8). */
  readonly touch: (frame: Frame, row: A, deletedRevision: number | null) => void;
}

class CollectionRowMismatch extends Schema.TaggedError<
  CollectionRowMismatch,
  { readonly brand: unique symbol }
>()("CollectionRowMismatch", { collection: Schema.String, id: Schema.String }) {}

const isNotFound = Schema.is(NotFound);
const isConflict = Schema.is(Conflict);

const makeMemoryCollection = <A extends Row>(
  { read, write, changeLog }: MemoryAccess,
  definition: CollectionDef<A>,
): Collection<A> => {
  const collection: MemoryCollection<A> = {
    definition,
    checkedRow: checkRows(definition),
    touch: (frame, row, deletedRevision) => {
      if (definition.view === true || (definition.sync?.length ?? 0) > 0) {
        frame.viewTouched.add(row.workspaceId);
      }
      changeLog.touch(frame.touched, definition, row, deletedRevision);
    },
  };
  changeLog.register(definition, collection.checkedRow);
  const rows = (state: MemoryState) => memoryTable(state, definition.name);
  return {
    get: (workspaceId, id) => read((state) => fetch(collection, rows(state), workspaceId, id)),
    find: (workspaceId, id) =>
      read((state) =>
        Effect.succeed(Option.fromUndefinedOr(lookup(collection, rows(state), workspaceId, id))),
      ),
    getForUpdate: (workspaceId, id, revision) =>
      write("getForUpdate", (state) =>
        locatedRow(collection, rows(state), workspaceId, id, revision),
      ),
    lock: (workspaceId, id) =>
      write("lock", (state) => fetch(collection, rows(state), workspaceId, id)),
    insert: (row) =>
      write("insert", (state, frame) => insertRow(collection, rows(state), frame, row)),
    update: (next, revision) =>
      write("update", (state, frame) => updateRow(collection, rows(state), frame, next, revision)),
    remove: (workspaceId, id, revision) =>
      write("remove", (state, frame) =>
        removeRow(collection, state, frame, { workspaceId, id }, revision),
      ),
    list: (workspaceId, query) =>
      read((state) =>
        Effect.succeed(runQuery(workspaceRows(collection, rows(state), workspaceId), query)),
      ),
    listGlobal: (query) =>
      read((state) =>
        Effect.succeed(
          runQuery(EffectArray.map([...rows(state).values()], collection.checkedRow), query),
        ),
      ),
    findUnique: (name, key, workspaceId) =>
      read((state) => findUnique(collection, state, name, key, workspaceId)),
  };
};

const checkRows = <A extends Row>(definition: CollectionDef<A>) => {
  const isRow = Schema.is(Schema.toType(definition.schema));
  return (row: Row): A => {
    if (isRow(row)) return row;
    return Option.getOrThrowWith(Option.none<A>(), () =>
      CollectionRowMismatch.make({ collection: definition.name, id: row.id }),
    );
  };
};

const lookup = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: ReadonlyMap<string, Row>,
  workspaceId: WorkspaceId,
  id: string,
): A | undefined => {
  const row = rows.get(id);
  return row !== undefined && row.workspaceId === workspaceId
    ? collection.checkedRow(row)
    : undefined;
};

const notFound = <A extends Row>(collection: MemoryCollection<A>, id: string): NotFoundError =>
  NotFound.make({ entity: collection.definition.entity, id });

const fetch = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: ReadonlyMap<string, Row>,
  workspaceId: WorkspaceId,
  id: string,
): Effect.Effect<A, NotFoundError> => {
  const row = lookup(collection, rows, workspaceId, id);
  return row === undefined ? Effect.fail(notFound(collection, id)) : Effect.succeed(row);
};

/** The stored row at the expected revision (if given), or the error to fail with. */
const locate = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: ReadonlyMap<string, Row>,
  workspaceId: WorkspaceId,
  id: string,
  expectedRevision: number | undefined,
): A | NotFoundError | Conflict => {
  const row = lookup(collection, rows, workspaceId, id);
  if (row === undefined) return notFound(collection, id);
  if (expectedRevision !== undefined && row.revision !== expectedRevision) {
    return Conflict.make({ reason: "revision_changed", currentRevision: row.revision });
  }
  return row;
};

const isLocateError = <A extends Row>(
  value: A | NotFoundError | Conflict,
): value is NotFoundError | Conflict => isNotFound(value) || isConflict(value);

const locatedRow = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: ReadonlyMap<string, Row>,
  workspaceId: WorkspaceId,
  id: string,
  expectedRevision: number | undefined,
): Effect.Effect<A, NotFoundError | Conflict> => {
  const found = locate(collection, rows, workspaceId, id, expectedRevision);
  return isLocateError(found) ? Effect.fail(found) : Effect.succeed(found);
};

const insertRow = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: Map<string, Row>,
  frame: Frame,
  row: A,
): Effect.Effect<A, UniqueViolation> => {
  if (rows.has(row.id)) {
    return Effect.fail(
      UniqueViolation.make({ collection: collection.definition.name, constraint: "primary" }),
    );
  }
  return putRow(collection, rows, frame, { ...row, revision: 1 });
};

const updateRow = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: Map<string, Row>,
  frame: Frame,
  next: A,
  expectedRevision: number,
): Effect.Effect<A, NotFoundError | Conflict | UniqueViolation> => {
  const found = locate(collection, rows, next.workspaceId, next.id, expectedRevision);
  if (isLocateError(found)) return Effect.fail(found);
  return putRow(collection, rows, frame, { ...next, revision: expectedRevision + 1 }, found);
};

const putRow = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: Map<string, Row>,
  frame: Frame,
  stored: A,
  prior?: A,
): Effect.Effect<A, UniqueViolation> => {
  const broken = violation(collection, rows, stored);
  if (broken !== undefined) return Effect.fail(broken);
  rows.set(stored.id, stored);
  // A child row moved to another entity changes its old entity too (rule S8).
  if (prior !== undefined) collection.touch(frame, prior, null);
  collection.touch(frame, stored, null);
  return Effect.succeed(stored);
};

const removeRow = <A extends Row>(
  collection: MemoryCollection<A>,
  state: MemoryState,
  frame: Frame,
  { workspaceId, id }: { readonly workspaceId: WorkspaceId; readonly id: string },
  expectedRevision: number | undefined,
): Effect.Effect<void, NotFoundError | Conflict> => {
  const rows = memoryTable(state, collection.definition.name);
  const found = locate(collection, rows, workspaceId, id, expectedRevision);
  if (isLocateError(found)) return Effect.fail(found);
  // number_reservations_document_fk has no ON DELETE action.
  if (collection.definition.name === DOCUMENTS_TABLE && hasReservation(state, workspaceId, id)) {
    return memoryDefect(`number_reservations_document_fk: document ${id} has a reserved number`);
  }
  rows.delete(id);
  collection.touch(frame, found, found.revision);
  return Effect.void;
};

const hasReservation = (state: MemoryState, workspaceId: WorkspaceId, id: string): boolean =>
  EffectArray.some(
    [...state.reservations.values()],
    (r) => r.workspaceId === workspaceId && r.documentId === id,
  );

const workspaceRows = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: ReadonlyMap<string, Row>,
  workspaceId: WorkspaceId,
): ReadonlyArray<A> =>
  EffectArray.map(
    EffectArray.filter(rows.values(), (row) => row.workspaceId === workspaceId),
    collection.checkedRow,
  );

/** The index tuple of row, or undefined for rows outside the index or with a NULL key field. */
const uniqueKey = <A extends Row>(row: A, constraint: UniqueConstraint<A>): string | undefined => {
  const key = constraint.key(row);
  if (key === null || EffectArray.some(key, (value) => value === null)) return undefined;
  return encodeTuple([constraint.scope === "workspace" ? row.workspaceId : "*", ...key]);
};

const violation = <A extends Row>(
  collection: MemoryCollection<A>,
  rows: ReadonlyMap<string, Row>,
  row: A,
): UniqueViolation | undefined => {
  for (const constraint of collection.definition.unique ?? []) {
    const key = uniqueKey(row, constraint);
    if (key === undefined) continue;
    for (const other of rows.values()) {
      if (conflictsWith(collection, row, other, constraint, key)) {
        return UniqueViolation.make({
          collection: collection.definition.name,
          constraint: constraint.name,
        });
      }
    }
  }
  return undefined;
};

const conflictsWith = <A extends Row>(
  collection: MemoryCollection<A>,
  row: A,
  other: Row,
  constraint: UniqueConstraint<A>,
  key: string,
): boolean =>
  other.id !== row.id &&
  (constraint.scope !== "workspace" || other.workspaceId === row.workspaceId) &&
  uniqueKey(collection.checkedRow(other), constraint) === key;

const findUnique = <A extends Row>(
  collection: MemoryCollection<A>,
  state: MemoryState,
  name: string,
  key: ReadonlyArray<Scalar>,
  workspaceId: WorkspaceId | undefined,
): Effect.Effect<Option.Option<A>> => {
  const definition = collection.definition;
  const found = EffectArray.findFirst(definition.unique ?? [], (entry) => entry.name === name);
  if (Option.isNone(found)) return memoryDefect(`${definition.name} has no unique "${name}"`);
  const constraint = found.value;
  if (constraint.scope === "workspace" && workspaceId === undefined) {
    return memoryDefect(`${definition.name}.${name} needs a workspaceId`);
  }
  const wanted = encodeTuple([constraint.scope === "workspace" ? workspaceId : "*", ...key]);
  for (const row of memoryTable(state, definition.name).values()) {
    if (constraint.scope === "workspace" && row.workspaceId !== workspaceId) continue;
    const candidate = collection.checkedRow(row);
    if (uniqueKey(candidate, constraint) === wanted) return Effect.succeedSome(candidate);
  }
  return Effect.succeedNone;
};

// Counters, reservations, request log, and audit

const makeMemoryNumbering = ({
  read,
  write,
}: MemoryAccess): Pick<CoreStoreService, "counters" | "reservations"> => ({
  counters: {
    lock: (key) => write("counters.lock", (state, frame) => lockCounter(state, frame, key)),
    peek: (key) => read((state) => Effect.succeed(state.counters.get(counterKey(key)) ?? 1)),
    set: (key, next) =>
      write("counters.set", (state, frame) => setCounter(state, frame, key, next)),
  },
  reservations: {
    tryReserve: (reservation) =>
      write("reservations.tryReserve", (state, frame) => tryReserve(state, frame, reservation)),
  },
});

const makeMemoryRequestLog = ({ read, write }: MemoryAccess): CoreStoreService["requestLog"] => ({
  claim: (scope, key, now, onClaim) =>
    write("requestLog.claim", (state, frame): Effect.Effect<Claim> => {
      if (frame.parent !== null) {
        return memoryDefect(
          "requestLog.claim inside a savepoint; claim in the outermost transaction",
        );
      }
      return claimKey(state, logKey(scope, key), now);
    }).pipe(
      Effect.tap((outcome) =>
        onClaim === undefined ? Effect.void : onClaim(outcome._tag === "Existing"),
      ),
    ),
  lookup: (scope, key, now) =>
    read((state) => {
      const existing = state.requestLog.get(logKey(scope, key));
      if (existing === undefined || isPending(existing) || existing.expiresAt <= now) {
        return Effect.succeedNone;
      }
      return Effect.succeedSome(existing);
    }),
  complete: (entry) => write("requestLog.complete", (state) => completeClaim(state, entry)),
});

const makeMemoryAudit = ({ read, write }: MemoryAccess): CoreStoreService["audit"] => ({
  append: (workspaceId, entry) =>
    write("audit.append", (state, frame) => {
      frame.viewTouched.add(workspaceId);
      return appendAudit(state, workspaceId, entry);
    }),
  history: (workspaceId, subject) => read((state) => auditHistory(state, workspaceId, subject)),
});

const counterKey = (key: CounterKey) => encodeTuple([key.workspaceId, key.seriesId, key.period]);

const lockCounter = (
  state: MemoryState,
  frame: Frame,
  counter: CounterKey,
): Effect.Effect<number> => {
  const key = counterKey(counter);
  frame.lockedCounters.add(key);
  const next = state.counters.get(key);
  if (next !== undefined) return Effect.succeed(next);
  state.counters.set(key, 1);
  return Effect.succeed(1);
};

const setCounter = (
  state: MemoryState,
  frame: Frame,
  counter: CounterKey,
  next: number,
): Effect.Effect<void> => {
  const key = counterKey(counter);
  const current = state.counters.get(key);
  if (current === undefined || !holdsCounter(frame, key)) {
    return memoryDefect(`counters.set without counters.lock in this transaction (${key})`);
  }
  if (!Number.isInteger(next) || next < current) {
    return memoryDefect(`counter ${key} must grow (${current} -> ${next})`);
  }
  state.counters.set(key, next);
  return Effect.void;
};

const tryReserve = (
  state: MemoryState,
  frame: Frame,
  reservation: Reservation,
): Effect.Effect<boolean> => {
  const key = encodeTuple([reservation.workspaceId, reservation.kind, reservation.number]);
  if (state.reservations.has(key)) return Effect.succeed(false);
  // A taken key inserts nothing; deferred FK checks run at outermost commit.
  state.reservations.set(key, reservation);
  frame.deferredReservations.push(reservation);
  return Effect.succeed(true);
};

const scopeKey = (scope: RequestScope) =>
  scope._tag === "Workspace" ? `w:${scope.workspaceId}` : `u:${scope.userId}`;

const logKey = (scope: RequestScope, key: string) => encodeTuple([scopeKey(scope), key]);

const claimKey = (state: MemoryState, key: string, now: string): Effect.Effect<Claim> => {
  const existing = state.requestLog.get(key);
  // Transactions serialize, so a pending claim can only belong to the current transaction.
  if (isPending(existing))
    return memoryDefect(`request key ${key} claimed twice in one transaction`);
  if (existing !== undefined && existing.expiresAt > now) {
    return Effect.succeed({ _tag: "Existing", entry: existing });
  }
  state.requestLog.set(key, { _tag: "Pending" });
  return Effect.succeed({ _tag: "Claimed" });
};

const completeClaim = (state: MemoryState, entry: RequestLogEntry): Effect.Effect<void> => {
  const key = logKey(entry.scope, entry.key);
  if (!isPending(state.requestLog.get(key))) {
    return memoryDefect(`requestLog.complete without a claim (${key})`);
  }
  state.requestLog.set(key, entry);
  return Effect.void;
};

const AuditJson = Schema.fromJsonString(AuditEntry);
const encodeAudit = Schema.encodeResult(AuditJson);
const decodeAudit = Schema.decodeResult(AuditJson);

const appendAudit = (
  state: MemoryState,
  workspaceId: WorkspaceId,
  entry: AuditEntry,
): Effect.Effect<void> => {
  const encoded = encodeAudit(entry);
  if (Result.isFailure(encoded)) return Effect.die(encoded.failure);
  state.audit.push({ workspaceId, json: encoded.success });
  return Effect.void;
};

const auditHistory = (
  state: MemoryState,
  workspaceId: WorkspaceId,
  subject: AuditEntry["subject"],
): Effect.Effect<ReadonlyArray<AuditEntry>> => {
  const entries: AuditEntry[] = [];
  for (const row of state.audit) {
    if (row.workspaceId !== workspaceId) continue;
    const decoded = decodeAudit(row.json);
    if (Result.isFailure(decoded)) return Effect.die(decoded.failure);
    const entry = decoded.success;
    if (entry.subject.entity === subject.entity && entry.subject.id === subject.id)
      entries.push(entry);
  }
  return Effect.succeed(
    entries.sort((a, b) => {
      if (a.at < b.at) return -1;
      return a.at > b.at ? 1 : 0;
    }),
  );
};

// Store state and keys

/** The documents collection's name (DocumentsTable in modules/documents/record.ts). */
const DOCUMENTS_TABLE = "documents";

const memoryDefect = (message: string) => Effect.die(new Error(`CoreStore: ${message}`));

/** A request key claimed by the running transaction but not completed yet. */
interface PendingClaim {
  readonly _tag: "Pending";
}

interface MemoryState {
  readonly tables: Map<string, Map<string, Row>>;
  readonly counters: Map<string, number>;
  readonly reservations: Map<string, Reservation>;
  readonly requestLog: Map<string, RequestLogEntry | PendingClaim>;
  /** JSON-encoded entries, append-only. */
  readonly audit: Array<{ readonly workspaceId: WorkspaceId; readonly json: string }>;
}

const emptyState = (): MemoryState => ({
  tables: new Map(),
  counters: new Map(),
  reservations: new Map(),
  requestLog: new Map(),
  audit: [],
});

const copyState = (s: MemoryState): MemoryState => ({
  tables: new Map(EffectArray.map([...s.tables], ([name, rows]) => [name, new Map(rows)])),
  counters: new Map(s.counters),
  reservations: new Map(s.reservations),
  requestLog: new Map(s.requestLog),
  audit: [...s.audit],
});

const isPending = (v: RequestLogEntry | PendingClaim | undefined): v is PendingClaim =>
  v !== undefined && "_tag" in v && v._tag === "Pending";

const memoryTable = (state: MemoryState, name: string): Map<string, Row> => {
  let rows = state.tables.get(name);
  if (rows === undefined) {
    rows = new Map();
    state.tables.set(name, rows);
  }
  return rows;
};

const encodeKey = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));

const encodeTuple = <A extends ReadonlyArray<string | number | boolean | null | undefined>>(
  key: A,
) => Option.getOrThrow(encodeKey(key));
