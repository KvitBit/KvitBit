import { expect, test } from "bun:test";
import {
  type CachedCollection,
  type CachedList,
  type CachedRecord,
  type CachePlan,
  type CacheState,
  type CollectionProgress,
  emptyCache,
  emptyPlan,
  type LookupSnapshot,
  CachePlanner as planner,
  type SavedView,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { database } from "../testing/sqlite";
import { openCache } from "./sqlite-cache";
import { initialize, scopes } from "./sqlite-store";

const workspace = { _tag: "Workspace", userId: "test", workspaceId: "demo" } as const;
const open = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  const ensure = yield* initialize(sql);
  yield* ensure(workspace);
  return yield* openCache(sql, workspace);
});
const page = (key: string, ids: readonly string[]): CachedList => ({
  collection: "documents",
  key,
  ids,
  body: { items: Arr.map(ids, (id) => ({ id })) },
  tag: "tag",
  storedAt: 12,
  stale: false,
});
const put = (id: string, revision: number) =>
  planner.planRecord(
    "documents",
    id,
    revision,
    { amount: "123456789012345.0001", date: "2026-12-13" },
    15,
  );
const head = planner.planCheckpoint("A", "tag", 1, "view");
const lookup = planner.planLookup("config", 1, { profile: "synthetic" }, 1);
const feed: CachePlan = {
  ...planner.planCheckpoint("B", "tag", 2),
  checkpointAfter: Option.some("A"),
  staleLists: ["documents"],
  staleRecords: [{ collection: "documents", id: "a" }],
};
const marker: CollectionProgress = {
  collection: "documents",
  tag: "tag",
  cursor: null,
  pending: [],
  delta: null,
  storedAt: 12,
  stale: false,
};
const sequence: CachePlan[] = [
  planner.readAt(put("a", 2), null),
  head,
  {
    ...emptyPlan,
    view: { cursor: "A", tag: "view", value: { key: "report", savedAt: 5, body: [1] } },
  },
  put("a", 2),
  put("a", 1),
  planner.planRecord("documents", "a", 2, null, 20),
  lookup,
  lookup,
  planner.planLookup("config", 2, { denied: true }, 5),
  {
    ...emptyPlan,
    putLists: [page("first", ["a", "b"]), page("second", ["b", "a"])],
    putProgress: marker,
  },
  {
    ...put("b", 2),
    progressAfter: { collection: "documents", previous: marker },
    backfill: "batch",
  },
  feed,
  {
    ...put("b", 3),
    progressAfter: { collection: "documents", previous: marker },
    backfill: "batch",
  },
  { ...feed, checkpoint: head.checkpoint, deleteRecords: [{ collection: "documents", id: "b" }] },
  planner.readAt({ ...put("a", 4), putLists: [page("first", [])] }, "A"),
  planner.readAt({ ...put("b", 4), backfill: "batch" }, "A"),
  { ...emptyPlan, putLists: [page("first", ["a"])] },
  planner.planRemove("documents", "b"),
  planner.planRemove("documents", "a"),
];

function generated(seed: number) {
  let state = seed;
  const draw = (size: number) => {
    state = (state * 16807) % 2147483647;
    return state % size;
  };
  return Array.from({ length: 35 }, () => {
    const id = draw(2) === 1 ? "a" : "b";
    const choices: CachePlan[] = [
      put(id, draw(5)),
      planner.planRemove("documents", id),
      feed,
      lookup,
      { ...emptyPlan, putLists: [page(draw(2) === 1 ? "first" : "second", [id])] },
      planner.readAt(put(id, draw(5)), draw(2) === 1 ? "B" : null),
    ];
    return choices[draw(choices.length)] ?? emptyPlan;
  });
}

type Cache = Effect.Success<ReturnType<typeof openCache>>;
const observe = Effect.fnUntraced(function* (cache: Cache) {
  const checkpoint = yield* cache.readCheckpoint;
  const coverage = yield* cache.readCoverage;
  const records = new Map<string, CachedRecord>();
  const lists = new Map<string, CachedList>();
  const lookups = new Map<string, LookupSnapshot>();
  const progress = new Map<CachedCollection, CollectionProgress>();
  const views = new Map<string, SavedView>();
  for (const id of ["a", "b"] as const) {
    const row = yield* cache.readRecord("documents", id);
    if (Option.isSome(row)) records.set(planner.recordKey("documents", id), row.value);
  }
  const configLookup = yield* cache.readLookup("config");
  if (Option.isSome(configLookup)) lookups.set("config", configLookup.value);
  const docProgress = yield* cache.readProgress("documents");
  if (Option.isSome(docProgress)) progress.set("documents", docProgress.value);
  const reportView = yield* cache.readView("report");
  if (Option.isSome(reportView)) views.set("report", reportView.value);
  for (const key of ["first", "second"]) {
    const row = yield* cache.readList("documents", key);
    if (Option.isSome(row)) lists.set(planner.recordKey("documents", key), row.value);
  }
  return { checkpoint, coverage, records, lists, lookups, progress, views };
});
const expected = (state: CacheState) => ({
  ...state,
  records: new Map(state.records),
  lists: new Map(state.lists),
  lookups: new Map(state.lookups),
  progress: new Map(state.progress),
  views: new Map(state.views),
  coverage: planner.coverage(state),
});

for (const [name, plans] of [
  ["handwritten", sequence],
  ["generated", [...sequence, ...generated(726), ...generated(710)]],
] as const)
  test(
    `SQLite agrees with the planner after each ${name} step and reopen`,
    () =>
      database(
        Effect.fnUntraced(function* (a, b) {
          const cache = yield* open(a);
          let state = emptyCache;
          for (const plan of plans) {
            yield* cache.commitCache(plan);
            state = planner.applyCachePlan(state, plan);
            const step = yield* observe(cache);
            expect(step).toEqual(expected(state));
          }
          const reopened = yield* open(b);
          const afterReopen = yield* observe(reopened);
          expect(afterReopen).toEqual(expected(state));
        }),
      ),
    20000,
  );

test("a failed final checkpoint rolls back earlier rows and membership", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const cache = yield* open(a);
      const old = { ...head, putLists: [page("first", ["a"])] };
      yield* cache.commitCache(old);
      yield* a`CREATE TEMP TRIGGER fail BEFORE UPDATE ON cache_checkpoint BEGIN SELECT RAISE(ABORT,'SQLITE_ABORT'); END`;
      yield* Effect.flip(
        cache.commitCache({
          ...feed,
          putRecords: put("b", 1).putRecords,
          dropListsWith: [{ collection: "documents", id: "a" }],
        }),
      );
      const other = yield* open(b);
      const rolledBack = yield* observe(other);
      expect(rolledBack).toEqual(expected(planner.applyCachePlan(emptyCache, old)));
      yield* other.commitCache(planner.planRemove("documents", "a"));
      const removed = yield* cache.readList("documents", "first");
      expect(removed).toEqual(Option.none());
    }),
  ));

test("concurrent feed and HTTP commits serialize across connections", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const cache = yield* open(a);
      const peer = yield* open(b);
      yield* cache.commitCache(head);
      const http = planner.readAt(put("a", 2), "A");
      yield* Effect.all([cache.commitCache(feed), peer.commitCache(http)], { concurrency: 2 });
      const result = yield* cache.readRecord("documents", "a");
      expect(Option.getOrUndefined(result)?.stale).toBe(true);
      const advanced = yield* peer.readCheckpoint;
      expect(advanced).toEqual(feed.checkpoint);
      yield* peer.wipeCache;
      yield* cache.commitCache(http);
      yield* cache.commitCache(planner.readAt(lookup, "A"));
      const wiped = yield* observe(cache);
      expect(wiped).toEqual(expected(emptyCache));
      yield* peer.commitCache(head);
      const rebuilt = yield* observe(cache);
      expect(rebuilt).toEqual(expected(planner.applyCachePlan(emptyCache, head)));
    }),
  ));

test("v1 migration, cache-only quota recovery and mixed scopes", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* a.unsafe(scopes);
      yield* a`INSERT INTO local_scope(scope_key,generation) VALUES ('old',42)`;
      yield* a`PRAGMA user_version=1`;
      const cache = yield* open(a);
      const ensure = yield* initialize(a);
      const identity = { _tag: "Account", userId: "test" } as const;
      yield* ensure(identity);
      const other = yield* openCache(a, identity);
      yield* other.commitCache(put("a", 4));
      yield* cache.commitCache({ ...head, putLists: [page("first", ["a"])] });
      yield* a`CREATE TEMP TRIGGER full BEFORE INSERT ON cache_record WHEN EXISTS (SELECT 1 FROM cache_checkpoint) BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END`;
      yield* a`CREATE TEMP TRIGGER full_lookup BEFORE INSERT ON cache_lookup WHEN EXISTS (SELECT 1 FROM cache_checkpoint) BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END`;
      for (const plan of [lookup, { ...put("b", 1), backfill: "batch" } as const]) {
        const failure = yield* Effect.flip(cache.commitCache(plan));
        expect(failure._tag).toBe("StorageQuota");
        const preserved = yield* cache.readCheckpoint;
        expect(preserved).toEqual(head.checkpoint);
      }
      yield* cache.commitCache(planner.readAt(put("b", 2), "A"));
      const recovered = yield* observe(cache);
      expect(recovered).toEqual(expected(emptyCache));
      const isolated = yield* other.readRecord("documents", "a");
      expect(Option.getOrUndefined(isolated)?.revision).toBe(4);
      const metadata = yield* a`SELECT generation FROM local_scope WHERE scope_key='old'`;
      expect(metadata).toEqual([{ generation: 42 }]);
      const members = yield* a`SELECT count(*) AS n FROM cache_member`;
      expect(members).toEqual([{ n: 0 }]);
    }),
  ));

test("indexed point reads decode one payload independent of cache size", () =>
  database(
    Effect.fnUntraced(function* (a, _b, payloadCount) {
      const cache = yield* open(a);
      const ids = Array.from({ length: 1200 }, (_, i) => String(i));
      yield* cache.commitCache({
        ...head,
        putRecords: Arr.flatMap(ids, (id) => put(id, 1).putRecords),
        putLists: [page("first", ids)],
      });
      const before = payloadCount();
      yield* cache.readRecord("documents", "50");
      expect(payloadCount() - before).toBe(1);
      yield* cache.readList("documents", "first");
      expect(payloadCount() - before).toBe(2);
      yield* cache.commitCache(put("50", 2));
      expect(payloadCount() - before).toBe(3);
      const queries = [
        [
          "SELECT payload, invalidated FROM cache_record WHERE scope_key=? AND collection=? AND id=?",
          "PRIMARY KEY",
        ],
        [
          "SELECT payload, invalidated FROM cache_list WHERE scope_key=? AND collection=? AND page=?",
          "PRIMARY KEY",
        ],
        [
          "SELECT page FROM cache_member WHERE scope_key=? AND collection=? AND id=?",
          "COVERING INDEX cache_reverse",
        ],
      ] as const;
      for (const [query, index] of queries) {
        const rows = yield* a.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, [
          "scope",
          "documents",
          "50",
        ]);
        expect(rows[0]?.detail).toContain("SEARCH");
        expect(rows[0]?.detail).toContain(index);
      }
    }),
  ));

test("SQLite page exhaustion leaves backfill at the last durable checkpoint", () =>
  database(
    Effect.fnUntraced(function* (a) {
      // Like the native driver, omit Bun’s inTransaction probe so Effect tries ROLLBACK.
      const client = yield* SqlClient.make({
        driver: "sqlite",
        spanAttributes: [],
        acquirer: a.reserve,
        compiler: Statement.makeCompilerSqlite(),
      }).pipe(Effect.provide(Reactivity.layer));
      const cache = yield* open(client);
      yield* cache.commitCache(head);
      yield* a`PRAGMA max_page_count=1`;
      const large = planner.planRecord("documents", "a", 1, Str.repeat("x", 256 * 1024), 1);
      const failure = yield* Effect.flip(cache.commitCache({ ...large, backfill: "batch" }));
      expect(failure._tag).toBe("StorageQuota");
      const saved = yield* observe(cache);
      expect(saved).toEqual(expected(planner.applyCachePlan(emptyCache, head)));
    }),
  ));

test("a finished backfill marker records edited ids like the planner, through reopen", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const cache = yield* open(a);
      const finished: CollectionProgress = {
        collection: "documents",
        tag: null,
        cursor: null,
        pending: [],
        delta: null,
        storedAt: 12,
        stale: false,
      };
      const restart = { ...emptyPlan, putProgress: finished };
      // A write reply with the collection invalidated, as an edit commits it.
      const edit = (id: string, revision: number) => ({
        ...put(id, revision),
        staleLists: ["documents" as const],
      });
      const plans: CachePlan[] = [
        { ...head, putLists: [page("first", ["a"])], putProgress: finished },
        edit("a", 2),
        edit("a", 3),
        edit("b", 1),
        feed,
        planner.planRemove("documents", "b"),
        edit("a", 5),
        restart,
        edit("b", 2),
        feed,
      ];
      let state = emptyCache;
      const deltas: unknown[] = [];
      const read = Effect.fnUntraced(function* (store: Cache) {
        const saved = yield* store.readProgress("documents");
        const coverage = yield* store.readCoverage;
        const first = yield* store.readList("documents", "first");
        return {
          marker: Option.getOrUndefined(saved),
          coverage,
          first: Option.getOrUndefined(first),
        };
      });
      const want = (model: CacheState) => ({
        marker: model.progress.get("documents"),
        coverage: planner.coverage(model),
        first: model.lists.get(planner.recordKey("documents", "first")),
      });
      for (const plan of plans) {
        yield* cache.commitCache(plan);
        state = planner.applyCachePlan(state, plan);
        deltas.push(state.progress.get("documents")?.delta ?? null);
        const step = yield* read(cache);
        expect(step).toEqual(want(state));
      }
      // The sequence covers a growing delta, a removal reset and a fresh restart.
      expect(deltas).toContainEqual({ changed: ["a"], generation: 2 });
      expect(deltas).toContainEqual({ changed: ["a", "b"], generation: 4 });
      expect(deltas).toContainEqual(null);
      expect(deltas.at(-1)).toEqual({ changed: ["b", "a"], generation: 2 });
      const reopened = yield* open(b);
      const afterReopen = yield* read(reopened);
      expect(afterReopen).toEqual(want(state));
    }),
  ));

test("SQLite rejects a superseded repair and persists the next guarded repair across reopen", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const cache = yield* open(a);
      const complete: CollectionProgress = { ...marker, delta: null };
      const replacement = { ...page("first", ["a"]), derived: true };
      const invalidate = { ...put("a", 2), staleLists: ["documents"] } as const;
      const repair = (previous: CollectionProgress) =>
        planner.readAt(
          {
            ...emptyPlan,
            backfill: "page",
            putLists: [replacement],
            putProgress: complete,
            progressAfter: { collection: "documents", previous },
          },
          "A",
        );
      yield* cache.commitCache({
        ...head,
        putLists: [page("first", ["a"])],
        putProgress: complete,
      });
      yield* cache.commitCache(invalidate);
      const first = yield* cache.readProgress("documents");
      yield* cache.commitCache(invalidate);
      yield* cache.commitCache(first.pipe(Option.getOrThrow, repair));
      const stale = yield* cache.readList("documents", "first");
      expect(Option.getOrThrow(stale).stale).toBe(true);
      const second = yield* cache.readProgress("documents");
      yield* cache.commitCache(second.pipe(Option.getOrThrow, repair));
      const reopened = yield* open(b);
      const saved = yield* reopened.readList("documents", "first");
      const progress = yield* reopened.readProgress("documents");
      expect(Option.getOrThrow(saved)).toEqual(replacement);
      expect(Option.getOrThrow(progress)).toEqual(complete);
    }),
  ));
