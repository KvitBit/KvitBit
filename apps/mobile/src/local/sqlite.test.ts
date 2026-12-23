import { expect, test } from "bun:test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { database } from "../testing/sqlite";
import { initialize, scopeKey, statement, storageFailure, transaction } from "./sqlite-store";

test("concurrent upgrades, isolated scope keys and idempotent opens", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const [first, second] = yield* Effect.all([initialize(a), initialize(b)], { concurrency: 2 });
      const scope = { _tag: "Workspace", userId: "a:b", workspaceId: "c'" } as const;
      const key = yield* scopeKey(scope);
      const other = yield* scopeKey({ ...scope, userId: "a", workspaceId: "b:c'" });
      expect(key).not.toBe(other);
      const initial = yield* first(scope);
      expect(initial).toMatchObject({ generation: 0, migration_state: "pending" });
      yield* a`UPDATE local_scope SET generation = 7`;
      expect((yield* second(scope)).generation).toBe(7);
      yield* first({ _tag: "Account", userId: "a:b" });
      const count = yield* b`SELECT count(*) AS n FROM local_scope`;
      expect(count).toEqual([{ n: 2 }]);
    }),
  ));

test("the writer reserves the lock before its first statement and queues other opens", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      yield* initialize(a);
      yield* initialize(b);
      const ready = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holding = yield* Deferred.succeed(ready, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        transaction(a),
        Effect.forkChild,
      );
      yield* Deferred.await(ready);
      const busy = yield* b`BEGIN IMMEDIATE`.pipe(statement, Effect.flip);
      expect(busy._tag).toBe("StorageAborted");
      const queued = yield* Effect.void.pipe(
        transaction(b),
        Effect.forkChild({ startImmediately: true }),
      );
      // Outlast SQLite's busy timeout. Only the JS writer queue can wait this long.
      yield* Effect.sleep(400);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holding);
      yield* Fiber.join(queued);
    }),
  ));

test("rollback leaves the other connection isolated and releases the writer after cancellation", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const ensure = yield* initialize(a);
      yield* initialize(b);
      const started = yield* Deferred.make<void>();
      const change = statement(a`INSERT INTO local_scope(scope_key) VALUES ('temporary')`);
      const fiber = yield* transaction(a)(
        change.pipe(
          Effect.andThen(Deferred.succeed(started, undefined)),
          Effect.andThen(Effect.never),
        ),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const visible = yield* b`SELECT * FROM local_scope`;
      expect(visible).toEqual([]);
      expect((yield* b`BEGIN IMMEDIATE`.pipe(statement, Effect.flip))._tag).toBe("StorageAborted");
      yield* Fiber.interrupt(fiber);
      expect((yield* change.pipe(Effect.andThen(change), transaction(a), Effect.flip))._tag).toBe(
        "StorageAborted",
      );
      yield* ensure({ _tag: "Account", userId: "ok" });
      const count = yield* b`SELECT count(*) AS n FROM local_scope`;
      expect(count).toEqual([{ n: 1 }]);
    }),
  ));

test("cancellation drains an in-flight statement before rollback", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      yield* initialize(a);
      const started = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const finished = yield* Deferred.make<void>();
      const delayed = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(resume)),
        Effect.andThen(a`INSERT INTO local_scope(scope_key) VALUES ('late')`),
        Effect.andThen(Deferred.succeed(finished, undefined)),
        statement,
        transaction(a),
      );
      const pending = yield* delayed.pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const cancelling = yield* Fiber.interrupt(pending).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(cancelling);
      const drained = yield* Deferred.isDone(finished);
      expect(drained).toBe(true);
      const rows = yield* b`SELECT * FROM local_scope`;
      expect(rows).toEqual([]);
    }),
  ));

test("an interrupted schema change rolls back the version and retries cleanly", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const upgrade = statement(a`CREATE TABLE interrupted (id INTEGER)`).pipe(
        Effect.andThen(statement(a`PRAGMA user_version=1`)),
        Effect.andThen(Effect.interrupt),
      );
      yield* upgrade.pipe(transaction(a), Effect.exit);
      const versionRows = yield* b`PRAGMA user_version`;
      expect(versionRows).toEqual([{ user_version: 0 }]);
      yield* initialize(b);
    }),
  ));

test("an open writer refuses a newer schema installed by a second connection", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const ensure = yield* initialize(a);
      yield* b`PRAGMA user_version=7`;
      const error = yield* ensure({ _tag: "Account", userId: "old" }).pipe(Effect.flip);
      expect(error._tag).toBe("StorageVersionChanged");
      const rows = yield* b`SELECT * FROM local_scope`;
      expect(rows).toEqual([]);
    }),
  ));

test("future or malformed databases are preserved", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      yield* a`CREATE TABLE local_scope (value TEXT)`;
      yield* a`INSERT INTO local_scope VALUES ('untouched')`;
      for (const version of [0, 1, 2, 3, 4, 5, 6, 7]) {
        yield* a.unsafe(`PRAGMA user_version = ${version}`);
        expect((yield* Effect.flip(initialize(b)))._tag).toBe("StorageVersionChanged");
        const values = yield* a`SELECT value FROM local_scope`;
        expect(values).toEqual([{ value: "untouched" }]);
      }
    }),
  ));

test("driver errors discard payloads", () => {
  expect(storageFailure(new Error("database or disk is full"))._tag).toBe("StorageQuota");
  expect(storageFailure(new Error("cannot open private payload"))._tag).toBe("StorageUnavailable");
  expect(String(storageFailure(new Error("SQLITE_ABORT private payload")))).not.toContain(
    "private payload",
  );
});
