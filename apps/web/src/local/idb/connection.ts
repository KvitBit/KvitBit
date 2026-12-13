/**
 * One scope database's connection (ADR-0014 invariant 2). The handle opens lazily under a
 * semaphore. `versionchange` or `VersionError` turns the scope read-only until reload. An
 * abnormal close (`onclose`, or Safari's `UnknownError`/`InvalidStateError` on a request) drops
 * the handle and reopens with backoff; the reopened cache is suspect and is wiped before use,
 * while the outbox stays.
 */

import type { PersistenceEvent, StorageError, StorageScope } from "@kvitbit/ui-port/local";
import { StorageVersionChanged } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { Bodies, CACHE_WRITE } from "./bodies";
import { ConnectionLost, type IdbError, isConnectionLost, unavailable } from "./errors";
import { IdbRequest, type TxBody, type TxSpec } from "./request";
import { SCOPE_VERSION, Upgrades } from "./schema";

export interface Connection {
  readonly name: string;
  readonly scope: StorageScope;
  /** Opens (or reuses) the handle; a reopen after an abnormal close wipes the cache first. */
  readonly ready: Effect.Effect<void, StorageError>;
  readonly run: <A>(spec: TxSpec, body: TxBody<A>) => Effect.Effect<A, StorageError>;
  /** Closes the handle for good: later calls fail `StorageUnavailable`. */
  readonly close: Effect.Effect<void>;
}

export interface ConnectionOptions {
  readonly factory: IDBFactory;
  readonly name: string;
  readonly scope: StorageScope;
  readonly publish: (event: PersistenceEvent) => void;
  /** Runs once after the first successful open (the registry fallback records the name). */
  readonly opened: Effect.Effect<void>;
}

interface State {
  db: IDBDatabase | null;
  readOnly: boolean;
  suspect: boolean;
  closed: boolean;
  registered: boolean;
}

/** A few quick reopens; a connection that keeps dropping reports `StorageUnavailable`. */
const REOPEN = { schedule: Schedule.exponential("25 millis"), times: 3 } as const;

const readOnly = StorageVersionChanged.make({ readOnly: true });
/** `onclose` fired between the open's success and its first use: reopen. */
const closedWhileOpening = ConnectionLost.make({ reason: "the handle closed while opening" });

export const makeConnection = Effect.fn("LocalIdb.connection")(function* (
  options: ConnectionOptions,
) {
  const state: State = {
    db: null,
    readOnly: false,
    suspect: false,
    closed: false,
    registered: false,
  };
  const lock = yield* Semaphore.make(1);
  const book = bookkeeping(state, options);

  /** The suspect cache of a reopened connection goes before anything reads it. */
  const recover = Effect.fn("LocalIdb.recover")(function* (db: IDBDatabase) {
    if (!state.suspect) return;
    yield* IdbRequest.transact(db, CACHE_WRITE, Bodies.wipeCache).pipe(
      Effect.tapError(book.lost(db)),
    );
    state.suspect = false;
    options.publish({ _tag: "Reopened", scope: options.scope });
  });

  const registerOnce = Effect.suspend(() => {
    if (state.registered) return Effect.void;
    state.registered = true;
    return options.opened;
  });

  const open = IdbRequest.open(
    options.factory,
    { name: options.name, version: SCOPE_VERSION, upgrade: Upgrades.scope },
    book.hooks,
  ).pipe(Effect.tapError(book.openFailed), Effect.andThen(registerOnce));

  const needsOpen = Effect.sync(() => state.db === null && !state.closed && !state.readOnly);

  const handle: Effect.Effect<IDBDatabase, IdbError> = Effect.when(open, needsOpen).pipe(
    Effect.andThen(book.current),
    Effect.tap(recover),
    lock.withPermits(1),
  );

  const connection: Connection = {
    name: options.name,
    scope: options.scope,
    ready: withReopen(handle.pipe(Effect.asVoid)),
    run: (spec, body) =>
      handle.pipe(
        Effect.flatMap((db) =>
          IdbRequest.transact(db, spec, body).pipe(Effect.tapError(book.lost(db))),
        ),
        withReopen,
      ),
    close: Effect.sync(() => {
      state.closed = true;
      state.db?.close();
      state.db = null;
    }),
  };
  return connection;
});

/** Retries a lost connection a few times, then reports it unavailable. */
const withReopen = <A>(attempt: Effect.Effect<A, IdbError>): Effect.Effect<A, StorageError> =>
  attempt.pipe(
    Effect.retry({ ...REOPEN, while: (error: IdbError) => isConnectionLost(error) }),
    Effect.catchTag("ConnectionLost", (error) =>
      Effect.fail(unavailable(`connection lost: ${error.reason}`)),
    ),
  );

/**
 * Which handle the connection holds. Every event names its handle, so a late event from a
 * replaced handle never drops the newer one; a fresh handle is taken synchronously in
 * `onsuccess`, so no fiber interruption between the open and the bookkeeping can leak it.
 */
const bookkeeping = (state: State, options: ConnectionOptions) => {
  /** Another tab upgrades or deletes the database: every handle of this scope is read-only. */
  const markReadOnly = (db: IDBDatabase | null) => {
    if (db === null || state.db === db) state.db = null;
    if (!state.readOnly) options.publish({ _tag: "ReadOnly" });
    state.readOnly = true;
  };
  /** Drops the failed handle; `null` (a failed open) only marks the cache suspect. */
  const drop = (db: IDBDatabase | null) => {
    db?.close();
    if (db !== null && state.db !== db) return;
    state.db = null;
    state.suspect = true;
  };
  /** A connection closed (or turned read-only) while the open was pending closes the handle. */
  const adopt = (db: IDBDatabase) => {
    if (state.closed || state.readOnly) return db.close();
    state.db = db;
  };
  const lost = (db: IDBDatabase | null) => (error: IdbError) =>
    Effect.sync(() => {
      if (isConnectionLost(error)) drop(db);
    });
  const openFailed = (error: IdbError) =>
    Effect.andThen(
      Effect.sync(() => {
        if (error._tag === "StorageVersionChanged") markReadOnly(null);
      }),
      lost(null)(error),
    );
  /** The installed handle, rechecked after an open (the connection may have closed meanwhile). */
  const current = Effect.suspend((): Effect.Effect<IDBDatabase, IdbError> => {
    if (state.closed) return Effect.fail(unavailable(`${options.name} is closed`));
    if (state.readOnly) return Effect.fail(readOnly);
    return state.db === null ? Effect.fail(closedWhileOpening) : Effect.succeed(state.db);
  });
  const hooks = {
    blocked: (pending: boolean) => options.publish({ _tag: "UpdatePending", pending }),
    opened: adopt,
    versionChange: markReadOnly,
    closed: drop,
  };
  return { hooks, lost, openFailed, current };
};
