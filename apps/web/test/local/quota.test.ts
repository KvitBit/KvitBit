import { describe, expect, test } from "bun:test";
import { CachePlanner, emptyPlan, type StorageError, StorageQuota } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { IDBFactory } from "fake-indexeddb";

import { Bodies } from "../../src/local/idb/bodies";
import { type Connection, makeConnection } from "../../src/local/idb/connection";
import type { TxBody, TxSpec } from "../../src/local/idb/request";
import { scopeStorage } from "../../src/local/idb/scope-storage";
import { Rows, workspace } from "./fixtures";

/** A real connection whose first `quotaFailures` read-write transactions fail with QuotaExceeded. */
const quotaConnection = (quotaFailures: number) =>
  Effect.gen(function* () {
    const log: Array<string> = [];
    let failures = quotaFailures;
    const real = yield* makeConnection({
      factory: new IDBFactory(),
      name: "kvitbit-web:u1:w1",
      scope: workspace,
      publish: () => undefined,
      opened: Effect.void,
    });
    const run = <A>(spec: TxSpec, body: TxBody<A>): Effect.Effect<A, StorageError> =>
      Effect.suspend(() => {
        const name =
          body === Bodies.wipeCache ? "wipe" : `${spec.mode}:${Arr.join(spec.stores, ",")}`;
        log.push(name);
        if (spec.mode === "readwrite" && name !== "wipe" && failures > 0) {
          failures -= 1;
          return Effect.fail(StorageQuota.make({}));
        }
        return real.run(spec, body);
      });
    const connection: Connection = { ...real, run };
    return { storage: scopeStorage(connection), log };
  });

describe("quota policy (ADR-0014 invariant 4)", () => {
  test("a failed backfill preserves the partial cache and reports the quota", async () => {
    const { storage, log } = await Effect.runPromise(quotaConnection(1));
    const exit = await Effect.runPromiseExit(
      storage.commitCache({ ...emptyPlan, backfill: "batch" }),
    );
    expect(exit).toEqual(Exit.fail(StorageQuota.make({})));
    expect(log).toEqual(["readwrite:records,lists,lookups,progress,views,meta"]);
  });

  test("lookup quota reaches the engine without wiping collection progress", async () => {
    const { storage, log } = await Effect.runPromise(quotaConnection(1));
    const plan = CachePlanner.planLookup("v1", 1, {}, 1);
    expect(await Effect.runPromiseExit(storage.commitCache(plan))).toEqual(
      Exit.fail(StorageQuota.make({})),
    );
    expect(log).toEqual(["readwrite:records,lists,lookups,progress,views,meta"]);
  });

  test("warming a saved view cannot evict offline collections on quota", async () => {
    const { storage, log } = await Effect.runPromise(quotaConnection(1));
    const view = { cursor: "a", tag: "1", value: { key: "team", savedAt: 1, body: [] } };
    expect(await Effect.runPromiseExit(storage.commitCache({ ...emptyPlan, view }))).toEqual(
      Exit.fail(StorageQuota.make({})),
    );
    expect(log).toEqual(["readwrite:records,lists,lookups,progress,views,meta"]);
  });

  test("a cache commit over quota wipes the cache and retries once", async () => {
    const { exit, log } = await quotaConnection(1).pipe(
      Effect.flatMap(({ storage, log: calls }) =>
        storage.commitCache(emptyPlan).pipe(
          Effect.exit,
          Effect.map((outcome) => ({
            exit: outcome,
            log: calls,
          })),
        ),
      ),
      Effect.runPromise,
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(log).toEqual([
      "readwrite:records,lists,lookups,progress,views,meta",
      "wipe",
      "readwrite:records,lists,lookups,progress,views,meta",
    ]);
  });

  test("the retry after the wipe drops the checkpoint, so the engine rehydrates", async () => {
    const plan = {
      ...emptyPlan,
      putRecords: [Rows.record("contacts", "c1", 2)],
      checkpoint: Option.some(Rows.checkpoint("c2")),
    };
    const stored = await quotaConnection(1).pipe(
      Effect.flatMap(({ storage }) =>
        Effect.andThen(
          storage.commitCache(plan),
          Effect.all(
            {
              record: storage.readRecord("contacts", "c1"),
              checkpoint: storage.readCheckpoint,
            },
            { concurrency: 1 },
          ),
        ),
      ),
      Effect.runPromise,
    );
    expect(Option.map(stored.record, (row) => row.revision)).toEqual(Option.some(2));
    expect(stored.checkpoint).toEqual(Option.none());
  });

  test("a second quota failure after the wipe surfaces as StorageQuota", async () => {
    const { exit, log } = await quotaConnection(2).pipe(
      Effect.flatMap(({ storage, log: calls }) =>
        storage.commitCache(emptyPlan).pipe(
          Effect.exit,
          Effect.map((outcome) => ({
            exit: outcome,
            log: calls,
          })),
        ),
      ),
      Effect.runPromise,
    );
    expect(exit).toEqual(Exit.fail(StorageQuota.make({})));
    expect(log).toHaveLength(3);
  });

  test("an outbox write over quota fails without touching the cache", async () => {
    const { exit, log } = await quotaConnection(1).pipe(
      Effect.flatMap(({ storage, log: calls }) =>
        storage
          .updateOutbox(() => [[], undefined])
          .pipe(
            Effect.exit,
            Effect.map((outcome) => ({
              exit: outcome,
              log: calls,
            })),
          ),
      ),
      Effect.runPromise,
    );
    expect(exit).toEqual(Exit.fail(StorageQuota.make({})));
    expect(log).toEqual(["readwrite:outbox"]);
  });
});
