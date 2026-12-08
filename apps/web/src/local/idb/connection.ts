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
import { type IdbError, isConnectionLost, unavailable } from "./errors";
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

  const markReadOnly = () => {
    state.db = null;
    if (!state.readOnly) options.publish({ _tag: "ReadOnly" });
    state.readOnly = true;
  };
  const drop = () => {
    state.db?.close();
    state.db = null;
    state.suspect = true;
  };

  const hooks = {
    blocked: (pending: boolean) => options.publish({ _tag: "UpdatePending", pending }),
    versionChange: markReadOnly,
    closed: drop,
  };

  /** The suspect cache of a reopened connection goes before anything reads it. */
  const recover = Effect.fn("LocalIdb.recover")(function* (db: IDBDatabase) {
    if (!state.suspect) return;
    yield* IdbRequest.transact(db, CACHE_WRITE, Bodies.wipeCache);
    state.suspect = false;
    options.publish({ _tag: "Reopened", scope: options.scope });
  });

  const open = IdbRequest.open(
    options.factory,
    { name: options.name, version: SCOPE_VERSION, upgrade: Upgrades.scope },
    hooks,
  ).pipe(
    Effect.tapError((error) =>
      Effect.sync(() => {
        if (error._tag === "StorageVersionChanged") markReadOnly();
      }),
    ),
    Effect.tap((db) =>
      Effect.sync(() => {
        state.db = db;
      }),
    ),
  );

  const registerOnce = Effect.suspend(() => {
    if (state.registered) return Effect.void;
    state.registered = true;
    return options.opened;
  });

  const handle: Effect.Effect<IDBDatabase, IdbError> = Effect.suspend(() => {
    if (state.closed) return Effect.fail(unavailable(`${options.name} is closed`));
    if (state.readOnly) return Effect.fail(readOnly);
    const db = state.db;
    return db === null ? Effect.tap(open, () => registerOnce) : Effect.succeed(db);
  }).pipe(Effect.tap(recover), lock.withPermits(1));

  const lost = (error: IdbError) =>
    Effect.sync(() => {
      if (isConnectionLost(error)) drop();
    });

  const withReopen = <A>(attempt: Effect.Effect<A, IdbError>): Effect.Effect<A, StorageError> =>
    attempt.pipe(
      Effect.tapError(lost),
      Effect.retry({ ...REOPEN, while: (error: IdbError) => isConnectionLost(error) }),
      Effect.catchTag("ConnectionLost", (error) =>
        Effect.fail(unavailable(`connection lost: ${error.reason}`)),
      ),
    );

  const connection: Connection = {
    name: options.name,
    scope: options.scope,
    ready: withReopen(handle.pipe(Effect.asVoid)),
    run: (spec, body) =>
      withReopen(handle.pipe(Effect.flatMap((db) => IdbRequest.transact(db, spec, body)))),
    close: Effect.sync(() => {
      state.closed = true;
      state.db?.close();
      state.db = null;
    }),
  };
  return connection;
});
