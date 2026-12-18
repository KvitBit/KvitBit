/**
 * Scope database names for browsers without `indexedDB.databases()`, so the sign-out and
 * other-user wipes (ADR-0014 invariant 5) still find every database. The registry holds names
 * only, never data, and lives outside the namespace's scope database prefix.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import type { IdbError } from "./errors";
import { IdbRequest, type TxBody, type TxSpec } from "./request";
import { REGISTRY_STORE, REGISTRY_VERSION, Upgrades } from "./schema";

const WRITE: TxSpec = { stores: [REGISTRY_STORE], mode: "readwrite", durability: "default" };
const READ: TxSpec = { stores: [REGISTRY_STORE], mode: "readonly", durability: "default" };

export interface Registry {
  readonly record: (name: string) => Effect.Effect<void, IdbError>;
  readonly forget: (name: string) => Effect.Effect<void, IdbError>;
  readonly names: Effect.Effect<ReadonlyArray<string>, IdbError>;
}

export const makeRegistry = ({
  factory,
  registryName,
}: {
  readonly factory: IDBFactory;
  readonly registryName: string;
}): Registry => {
  const spec = { name: registryName, version: REGISTRY_VERSION, upgrade: Upgrades.registry };
  const hooks = {
    blocked: () => undefined,
    opened: () => undefined,
    versionChange: () => undefined,
    closed: () => undefined,
  };
  const withDb = <A>(tx: TxSpec, body: TxBody<A>) =>
    Effect.acquireUseRelease(
      IdbRequest.open(factory, spec, hooks),
      (db) => IdbRequest.transact(db, tx, body),
      (db) => Effect.sync(() => db.close()),
    );
  const write =
    (put: boolean, name: string): TxBody<void> =>
    (tx, settle) => {
      const store = tx.objectStore(REGISTRY_STORE);
      if (put) store.put({ name });
      else store.delete(name);
      settle.ok(undefined);
    };
  const list: TxBody<ReadonlyArray<string>> = (tx, settle) => {
    const request = tx.objectStore(REGISTRY_STORE).getAllKeys();
    request.onsuccess = () => settle.ok(Arr.filter(request.result, Predicate.isString));
  };
  return {
    record: (name) => withDb(WRITE, write(true, name)),
    forget: (name) => withDb(WRITE, write(false, name)),
    names: withDb(READ, list),
  };
};
