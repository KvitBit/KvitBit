import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import {
  CachePlanner,
  LocalMemory,
  LocalPersistence,
  type NewIntent,
  REPLAY_WINDOW_MS,
  OutboxReducer as reducer,
  type ScopeStorage,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { database } from "../testing/sqlite";
import { sqlitePersistence } from "./sqlite-persistence";
import { scopes } from "./sqlite-store";

const scope = { _tag: "Workspace", userId: "user", workspaceId: "workspace" } as const;
const draft: NewIntent = {
  id: "create",
  scope,
  kind: "contacts.create",
  requestKey: "stable",
  payload: { name: "Sample" },
  target: null,
  aggregate: null,
  expectedRevision: null,
};
const enqueue = (db: ScopeStorage, input = draft) =>
  db.updateOutbox((rows) => {
    const result = reducer.enqueue(rows, input, 500);
    return [result.outbox, result.intent];
  });

test("v1 empty accounts migrate, and a late writer cannot cross a drop and recreate", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      yield* a.unsafe(scopes);
      yield* a`INSERT INTO local_scope(scope_key,generation) VALUES ('["Account","user"]',9)`;
      yield* a`PRAGMA user_version=1`;
      const first = yield* sqlitePersistence(a);
      const second = yield* sqlitePersistence(b);
      const account = { _tag: "Account", userId: "user" } as const;
      const listed = yield* first.scopes;
      expect(listed).toEqual([account]);
      const old = yield* first.open(scope);
      yield* enqueue(old);
      yield* old.updateLostAt(() => Option.some(1000));
      yield* second.drop(scope);
      const fresh = yield* second.open(scope);
      const late = yield* enqueue(old).pipe(Effect.flip);
      expect(late._tag).toBe("StorageAborted");
      const lateRead = yield* old.readLostAt.pipe(Effect.flip);
      expect(lateRead._tag).toBe("StorageAborted");
      const empty = yield* fresh.readOutbox;
      expect(empty).toEqual([]);
      const stamp = yield* fresh.readLostAt;
      expect(stamp).toEqual(Option.none());
    }),
  ));

test("writers serialize, reject duplicate identity, and only rewrite the changed intent", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const one = yield* (yield* sqlitePersistence(a)).open(scope);
      const two = yield* (yield* sqlitePersistence(b)).open(scope);
      yield* Effect.all(
        [enqueue(one), enqueue(two, { ...draft, id: "second", requestKey: "two" })],
        { concurrency: 2 },
      );
      const before = yield* two.readOutbox;
      expect(before).toMatchObject([{ seq: 0 }, { seq: 1 }]);
      const duplicate = yield* enqueue(one).pipe(Effect.flip);
      expect(duplicate._tag).toBe("StorageAborted");
      yield* a`CREATE TEMP TRIGGER unchanged BEFORE DELETE ON local_intent WHEN OLD.id='second' BEGIN SELECT RAISE(ABORT,'unchanged'); END`;
      yield* one.updateOutbox((rows) => [reducer.begin(rows, "create", 600), undefined]);
      const after = yield* two.readOutbox;
      expect(after).toEqual(reducer.begin(before, "create", 600));
    }),
  ));

test("the memory and SQLite adapters agree on pending targets, ambiguous replies, expiry and edit evidence", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const origin = yield* LocalMemory.makeOrigin;
      const tab = yield* LocalMemory.tab(origin, { locksAvailable: true });
      const memory = yield* LocalPersistence.pipe(
        Effect.flatMap((p) => p.open(scope)),
        Effect.provide(tab),
      );
      const disk = yield* (yield* sqlitePersistence(a)).open(scope);
      const reader = yield* (yield* sqlitePersistence(b)).open(scope);
      for (const db of [memory, disk]) {
        const head = yield* enqueue(db);
        yield* enqueue(db, {
          ...draft,
          id: "edit",
          kind: "contacts.update",
          aggregate: head.aggregate,
          target: { _tag: "Pending", intentId: head.id },
          requestKey: "edit-key",
        });
        yield* enqueue(db, {
          ...draft,
          id: "other",
          kind: "contacts.update",
          aggregate: "other",
          target: { _tag: "Server", id: "other" },
          expectedRevision: 7,
          base: { name: "Original" },
          requestKey: "other-key",
        });
        yield* db.updateOutbox((rows) => [reducer.begin(rows, head.id, 600), undefined]);
      }
      const claimed = yield* reader.readOutbox;
      const claimedMemory = yield* memory.readOutbox;
      expect(claimed).toEqual(claimedMemory);
      expect(claimed[2]?.base).toEqual({ name: "Original" });
      for (const db of [memory, reader]) {
        yield* db.updateOutbox((rows) => [reducer.recover(rows), undefined]);
        yield* db.updateOutbox((rows) => [reducer.begin(rows, "create", 700), undefined]);
        yield* db.updateOutbox((rows) => [
          reducer.settle(rows, "create", { _tag: "Network" }, 800).outbox,
          undefined,
        ]);
      }
      const retry = yield* disk.readOutbox;
      const retryMemory = yield* memory.readOutbox;
      expect(retry).toEqual(retryMemory);
      expect(retry[0]).toMatchObject({
        attempts: 2,
        firstSentAt: 600,
        requestKey: "stable",
        state: { _tag: "Backoff" },
      });
      yield* disk.updateOutbox((rows) => [reducer.expire(rows, 600 + REPLAY_WINDOW_MS), undefined]);
      const expired = yield* reader.readOutbox;
      expect(expired[0]?.state._tag).toBe("Unconfirmed");
      yield* reader.updateOutbox((rows) => {
        const discarded = reducer.discard(rows, "create");
        return [discarded._tag === "Discarded" ? discarded.outbox : rows, undefined];
      });
      const followers = yield* disk.readOutbox;
      expect(followers[0]?.state).toEqual({ _tag: "Stale", reason: "headResolved" });
    }),
  ));

test("future or malformed intents cannot be overwritten or discarded as empty", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const p = yield* sqlitePersistence(a);
      const db = yield* p.open(scope);
      const intent = yield* enqueue(db);
      for (const body of [
        "{",
        JSON.stringify({ ...intent, kind: "future" }),
        JSON.stringify({ ...intent, future: true }),
        JSON.stringify({ ...intent, seq: 99 }),
      ]) {
        yield* b`UPDATE local_intent SET body=${body}`;
        for (const action of [
          db.readOutbox.pipe(Effect.asVoid),
          db.updateOutbox(() => [[], undefined]),
          p.drop(scope),
        ]) {
          const failure = yield* action.pipe(Effect.flip);
          expect(failure._tag).toBe("StorageAborted");
        }
        const retained = yield* b`SELECT body FROM local_intent`;
        expect(retained).toEqual([{ body }]);
      }
    }),
  ));

test("failed settlement rolls back the outbox atomically", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const db = yield* (yield* sqlitePersistence(a)).open(scope);
      const intent = yield* enqueue(db);
      yield* a`CREATE TEMP TRIGGER quota BEFORE DELETE ON local_intent BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END`;
      const settle = db.updateOutbox(() => [[], true]);
      const error = yield* settle.pipe(Effect.flip);
      expect(error._tag).toBe("StorageQuota");
      const reader = yield* (yield* sqlitePersistence(b)).open(scope);
      const retained = yield* reader.readOutbox;
      expect(retained).toEqual([intent]);
      yield* a`DROP TRIGGER quota`;
      yield* settle;
      yield* reader.wipeCache;
      const settled = yield* reader.readOutbox;
      expect(settled).toEqual([]);
    }),
  ));

test("a real SQLite page limit refuses an enqueue without losing prior input", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const db = yield* (yield* sqlitePersistence(a)).open(scope);
      const reader = yield* (yield* sqlitePersistence(b)).open(scope);
      const saved = yield* enqueue(db);
      yield* a`PRAGMA max_page_count=1`;
      const failure = yield* enqueue(db, {
        ...draft,
        id: "huge",
        requestKey: "large",
        payload: Str.repeat("x", 256 * 1024),
      }).pipe(Effect.flip);
      expect(failure._tag).toBe("StorageQuota");
      const retained = yield* reader.readOutbox;
      expect(retained).toEqual([saved]);
    }),
  ));

test(
  "process death after enqueue, claim, server acknowledgement and local commit",
  () =>
    database(
      Effect.fnUntraced(function* (a) {
        const db = yield* (yield* sqlitePersistence(a)).open(scope);
        const [main] = yield* a<{ file: string }>`PRAGMA database_list`;
        if (main === undefined) return yield* Effect.die("Missing test database");
        for (const phase of ["enqueue", "claim", "ack", "settle"]) {
          const command = ChildProcess.make(
            "bun",
            [
              "-e",
              `
    import * as Effect from "effect/Effect";
    import {replay} from "../testing/sqlite-crash";
    await Effect.runPromise(Effect.scoped(replay(process.argv[1],process.argv[2],()=>process.exit(77))));
  `,
              main.file,
              phase,
            ],
            { cwd: import.meta.dir },
          );
          const code = yield* ChildProcessSpawner.ChildProcessSpawner.pipe(
            Effect.flatMap((spawner) => spawner.exitCode(command)),
            Effect.provide(BunServices.layer),
          );
          expect(Number(code)).toBe(77);
          const saved = yield* db.readOutbox;
          const state = phase === "enqueue" ? "Queued" : "InFlight";
          const expected = phase === "settle" ? [] : [{ state: { _tag: state } }];
          expect(saved).toMatchObject(expected);
          const next = reducer.next(reducer.recover(saved), 800);
          expect(Option.map(next, (row) => row.requestKey)).toEqual(
            phase === "settle" ? Option.none() : Option.some("stable"),
          );
        }
      }),
    ),
  30000,
);

test("losing the commit reply returns failure and preserves the committed request identity", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const loseReply = yield* Ref.make(false);
      const client = yield* SqlClient.make({
        driver: "sqlite",
        spanAttributes: [],
        acquirer: a.reserve,
        compiler: Statement.makeCompilerSqlite(),
        commit: (connection) =>
          connection.executeRaw("COMMIT", []).pipe(
            Effect.andThen(Ref.get(loseReply)),
            Effect.andThen((lost) => (lost ? Effect.die("lost connection") : Effect.void)),
          ),
      }).pipe(Effect.provide(Reactivity.layer));
      const db = yield* (yield* sqlitePersistence(client)).open(scope);
      yield* Ref.set(loseReply, true);
      const failure = yield* enqueue(db).pipe(Effect.flip);
      expect(failure._tag).toBe("StorageUnavailable");
      const reader = yield* (yield* sqlitePersistence(b)).open(scope);
      const retained = yield* reader.readOutbox;
      expect(retained).toMatchObject([{ requestKey: "stable", state: { _tag: "Queued" } }]);
    }),
  ));

test("v2 cache survives migration, wipes independently and rejects retired handles", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const previous = yield* (yield* sqlitePersistence(a)).open(scope);
      const plan = CachePlanner.planRecord("contacts", "contact", 1, { name: "Sample" }, 1);
      yield* previous.commitCache(plan);
      // Reconstruct the cache-only schema from the version preceding the outbox.
      yield* a`DROP TABLE cache_view`;
      yield* a`DROP TABLE cache_progress`;
      yield* a`DROP TABLE cache_lookup`;
      yield* a`DROP TABLE capture_file`;
      yield* a`DROP TABLE capture_job`;
      yield* a`DROP TABLE capture_value`;
      yield* a`DROP TABLE capture_import`;
      yield* a`DROP TABLE local_import`;
      yield* a`DROP TRIGGER start_session`;
      yield* a`DROP TABLE local_intent`;
      yield* a`DROP TABLE local_session`;
      yield* a`PRAGMA user_version=2`;
      const persistence = yield* sqlitePersistence(b);
      const db = yield* persistence.open(scope);
      const cached = yield* db.readRecord("contacts", "contact");
      expect(Option.isSome(cached)).toBe(true);
      const intent = yield* enqueue(db);
      yield* db.updateLostAt(() => Option.some(1200));
      yield* db.wipeCache;
      const wiped = yield* db.readRecord("contacts", "contact");
      expect(wiped).toEqual(Option.none());
      const saved = yield* db.readOutbox;
      expect(saved).toEqual([intent]);
      const stamp = yield* db.readLostAt;
      expect(stamp).toEqual(Option.some(1200));
      yield* persistence.drop(scope);
      const fresh = yield* persistence.open(scope);
      const late = yield* db.commitCache(plan).pipe(Effect.flip);
      expect(late).toMatchObject({ _tag: "StorageAborted", reason: "SQLite scope handle expired" });
      yield* fresh.commitCache(plan);
      const staleWipe = yield* db.wipeCache.pipe(Effect.flip);
      expect(staleWipe._tag).toBe("StorageAborted");
      const retained = yield* fresh.readRecord("contacts", "contact");
      expect(Option.isSome(retained)).toBe(true);
    }),
  ));

test("malformed session metadata preserves evidence and still permits cache eviction", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const p = yield* sqlitePersistence(a);
      const db = yield* p.open(scope);
      yield* enqueue(db);
      const stamp = -1;
      yield* db.commitCache(
        CachePlanner.planRecord("contacts", "contact", 1, { name: "Sample" }, 1),
      );
      yield* b`UPDATE local_session SET lost_at=${stamp}`;
      for (const action of [
        db.readLostAt.pipe(Effect.asVoid),
        db.updateOutbox(() => [[], undefined]),
        p.drop(scope),
      ]) {
        const failure = yield* action.pipe(Effect.flip);
        expect(failure._tag).toBe("StorageAborted");
      }
      yield* db.wipeCache;
      const evidence = yield* b`SELECT lost_at FROM local_session`;
      expect(evidence).toEqual([{ lost_at: stamp }]);
      const records = yield* b`SELECT * FROM cache_record`;
      expect(records).toEqual([]);
    }),
  ));

const settled = (id: string) =>
  CachePlanner.planRecord("contacts", id, 2, { name: "Settled" }, 900);
const settleAll = (db: ScopeStorage) =>
  db.settle(
    (rows) => [[], rows[0]?.id ?? "none"],
    (id) => settled(id),
  );
const snapshotOf = Effect.fnUntraced(function* (db: ScopeStorage, id: string) {
  const outbox = yield* db.readOutbox;
  const record = yield* db.readRecord("contacts", id);
  const checkpoint = yield* db.readCheckpoint;
  return { outbox, record: Option.getOrUndefined(record)?.revision, checkpoint };
});
const seedCache = (db: ScopeStorage) =>
  db
    .commitCache(CachePlanner.planCheckpoint("A", "tag", 1))
    .pipe(
      Effect.andThen(
        db.commitCache(CachePlanner.planRecord("contacts", "old", 1, { name: "Old" }, 1)),
      ),
    );

test("settle commits the outbox reduction and its cache write together, like memory", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const origin = yield* LocalMemory.makeOrigin;
      const tab = yield* LocalMemory.tab(origin, { locksAvailable: true });
      const memory = yield* LocalPersistence.pipe(
        Effect.flatMap((p) => p.open(scope)),
        Effect.provide(tab),
      );
      const disk = yield* (yield* sqlitePersistence(a)).open(scope);
      const reader = yield* (yield* sqlitePersistence(b)).open(scope);
      for (const db of [memory, disk]) {
        yield* seedCache(db);
        yield* enqueue(db);
        const id = yield* settleAll(db);
        expect(id).toBe("create");
      }
      const fromDisk = yield* snapshotOf(reader, "create");
      const fromMemory = yield* snapshotOf(memory, "create");
      expect(fromDisk).toEqual(fromMemory);
      expect(fromDisk).toMatchObject({ outbox: [], record: 2 });

      const next = yield* enqueue(disk, { ...draft, id: "next", requestKey: "next" });
      yield* a`CREATE TEMP TRIGGER boom BEFORE INSERT ON cache_record BEGIN SELECT RAISE(ABORT,'boom'); END`;
      const failure = yield* settleAll(disk).pipe(Effect.flip);
      expect(failure._tag).not.toBe("StorageQuota");
      const rolledBack = yield* snapshotOf(reader, "next");
      expect(rolledBack).toMatchObject({ outbox: [next], record: undefined });
    }),
  ));

test("settle on quota wipes the cache, retries without a checkpoint, then settles alone", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const disk = yield* (yield* sqlitePersistence(a)).open(scope);
      const reader = yield* (yield* sqlitePersistence(b)).open(scope);
      yield* seedCache(disk);
      yield* enqueue(disk);
      // Full only while the old cache is present: the wipe-first retry has room.
      yield* a`CREATE TEMP TRIGGER full BEFORE INSERT ON cache_record WHEN EXISTS (SELECT 1 FROM cache_checkpoint) BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END`;
      yield* settleAll(disk);
      const retried = yield* snapshotOf(reader, "create");
      expect(retried).toEqual({ outbox: [], record: 2, checkpoint: Option.none() });
      const old = yield* reader.readRecord("contacts", "old");
      expect(old).toEqual(Option.none());

      yield* a`DROP TRIGGER full`;
      yield* seedCache(disk);
      yield* enqueue(disk, { ...draft, id: "late", requestKey: "late" });
      yield* a`CREATE TEMP TRIGGER always BEFORE INSERT ON cache_record BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END`;
      yield* settleAll(disk);
      const alone = yield* snapshotOf(reader, "late");
      expect(alone).toEqual({ outbox: [], record: undefined, checkpoint: Option.none() });
      const wiped = yield* b`SELECT count(*) AS n FROM cache_record`;
      expect(wiped).toEqual([{ n: 0 }]);
    }),
  ));
