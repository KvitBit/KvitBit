/**
 * The Effect boundary around IndexedDB (ADR-0014 invariants 1 and 2). Each operation is one
 * synchronous function that creates the transaction or open request, issues every request and
 * attaches every handler before it returns; request callbacks run synchronously inside the
 * transaction's own tasks. The fiber only waits afterwards, so no Effect step, yield or timer
 * can land between creating a transaction and its last request. Handlers are never attached
 * in a later step (the mobile capture adapter's race).
 */

import { StorageAborted } from "@kvitbit/ui-port/local";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as References from "effect/References";

import { classify, type IdbError } from "./errors";

export interface TxSpec {
  readonly stores: ReadonlyArray<string>;
  readonly mode: IDBTransactionMode;
  /** `strict` for the outbox (invariant 4); the cache keeps the browser default. */
  readonly durability: IDBTransactionDurability;
}

/** How a transaction body reports from its request callbacks. */
export interface Settle<A> {
  /** The value `oncomplete` resolves with. */
  readonly ok: (value: A) => void;
  /** Rolls the transaction back; the operation fails with `StorageAborted{reason}`. */
  readonly abort: (reason: string) => void;
}

/**
 * Issues requests on `tx` synchronously and settles from their callbacks. A callback that
 * throws aborts the transaction (IndexedDB's own rule), so nothing partial commits.
 */
export type TxBody<A> = (tx: IDBTransaction, settle: Settle<A>) => void;

type Done<A> = (exit: Exit.Exit<A, IdbError>) => void;

interface TxHolder {
  tx: IDBTransaction | null;
  /** `abort()` ran already; a second call would throw. */
  aborted: boolean;
}

const errorOf = (event: Event): unknown =>
  Predicate.hasProperty(event.target, "error") ? event.target.error : null;

const begin = <A>(
  db: IDBDatabase,
  spec: TxSpec,
  body: TxBody<A>,
  holder: TxHolder,
  done: Done<A>,
): void => {
  const tx = db.transaction([...spec.stores], spec.mode, { durability: spec.durability });
  holder.tx = tx;
  let value: Option.Option<A> = Option.none();
  let reason: string | null = null;
  let firstError: unknown = null;
  tx.oncomplete = () =>
    done(
      Option.match(value, {
        onNone: () => Exit.fail(abortedBy("the transaction completed without a result")),
        onSome: Exit.succeed,
      }),
    );
  tx.onerror = (event) => {
    firstError ??= errorOf(event);
  };
  tx.onabort = () =>
    done(Exit.fail(reason === null ? classify(tx.error ?? firstError) : abortedBy(reason)));
  body(tx, {
    ok: (result) => {
      value = Option.some(result);
    },
    abort: (why) => {
      reason = why;
      holder.aborted = true;
      tx.abort();
    },
  });
};

const abortedBy = (reason: string): IdbError => StorageAborted.make({ reason });

/** A body threw before returning: roll back whatever it issued, then report the throw. */
const rollBack = (holder: TxHolder, cause: unknown): IdbError => {
  if (holder.tx !== null && !holder.aborted) holder.tx.abort();
  return classify(cause);
};

/** Runs one transaction: `body` issues everything synchronously, the fiber awaits the outcome. */
const transact: <A>(db: IDBDatabase, spec: TxSpec, body: TxBody<A>) => Effect.Effect<A, IdbError> =
  Effect.fn("LocalIdb.transact")(
    function* <A>(db: IDBDatabase, spec: TxSpec, body: TxBody<A>) {
      const outcome = yield* Deferred.make<A, IdbError>();
      const holder: TxHolder = { tx: null, aborted: false };
      yield* Effect.try({
        try: () =>
          begin(db, spec, body, holder, (exit) => {
            Deferred.doneUnsafe(outcome, exit);
          }),
        catch: (error) => rollBack(holder, error),
      });
      return yield* Deferred.await(outcome);
    },
    Effect.provideService(References.PreventSchedulerYield, true),
  );

export interface OpenHooks {
  /** `onblocked` (true) and its end (false): an upgrade waits for other tabs. */
  readonly blocked: (pending: boolean) => void;
  /**
   * The open succeeded: the owner takes the handle synchronously in `onsuccess`, so no fiber
   * interruption between the success and the owner's bookkeeping can leak it.
   */
  readonly opened: (db: IDBDatabase) => void;
  /** Another tab upgrades or deletes the database; this handle is already closed. */
  readonly versionChange: (db: IDBDatabase) => void;
  /** Abnormal closure (`onclose`) of this handle: its cache is suspect. */
  readonly closed: (db: IDBDatabase) => void;
}

export interface DatabaseSpec {
  readonly name: string;
  readonly version: number;
  readonly upgrade: (db: IDBDatabase, oldVersion: number) => void;
}

interface OpenHolder {
  abandoned: boolean;
}

/** One open function installs every handler (invariant 2). */
const beginOpen = (
  factory: IDBFactory,
  spec: DatabaseSpec,
  hooks: OpenHooks,
  holder: OpenHolder,
  done: Done<IDBDatabase>,
): void => {
  const request = factory.open(spec.name, spec.version);
  let blocked = false;
  const unblock = () => {
    if (blocked) hooks.blocked(false);
    blocked = false;
  };
  request.onupgradeneeded = (event) => spec.upgrade(request.result, event.oldVersion);
  request.onblocked = () => {
    blocked = true;
    hooks.blocked(true);
  };
  request.onerror = () => {
    unblock();
    done(Exit.fail(classify(request.error)));
  };
  request.onsuccess = () => {
    unblock();
    const db = request.result;
    if (holder.abandoned) return db.close();
    // Close synchronously and await nothing: waiting on the upgrading tab can deadlock it.
    db.onversionchange = () => {
      db.close();
      hooks.versionChange(db);
    };
    db.onclose = () => hooks.closed(db);
    hooks.opened(db);
    done(Exit.succeed(db));
  };
};

const openDatabase = Effect.fn("LocalIdb.open")(function* (
  factory: IDBFactory,
  spec: DatabaseSpec,
  hooks: OpenHooks,
) {
  const outcome = yield* Deferred.make<IDBDatabase, IdbError>();
  const holder: OpenHolder = { abandoned: false };
  yield* Effect.try({
    try: () =>
      beginOpen(factory, spec, hooks, holder, (exit) => {
        Deferred.doneUnsafe(outcome, exit);
      }),
    catch: classify,
  });
  return yield* Deferred.await(outcome).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        holder.abandoned = true;
      }),
    ),
  );
});

const beginDelete = (
  factory: IDBFactory,
  name: string,
  blocked: (pending: boolean) => void,
  done: Done<void>,
): void => {
  const request = factory.deleteDatabase(name);
  let waiting = false;
  const settle = (exit: Exit.Exit<void, IdbError>) => {
    if (waiting) blocked(false);
    done(exit);
  };
  request.onblocked = () => {
    waiting = true;
    blocked(true);
  };
  request.onsuccess = () => settle(Exit.void);
  request.onerror = () => classify(request.error).pipe(Exit.fail, settle);
};

/** Deletes a database once other connections close (they get `versionchange`). */
const deleteDatabase = Effect.fn("LocalIdb.delete")(function* (
  factory: IDBFactory,
  name: string,
  blocked: (pending: boolean) => void,
) {
  const outcome = yield* Deferred.make<void, IdbError>();
  yield* Effect.try({
    try: () =>
      beginDelete(factory, name, blocked, (exit) => {
        Deferred.doneUnsafe(outcome, exit);
      }),
    catch: classify,
  });
  return yield* Deferred.await(outcome);
});

export const IdbRequest = { transact, open: openDatabase, remove: deleteDatabase } as const;
