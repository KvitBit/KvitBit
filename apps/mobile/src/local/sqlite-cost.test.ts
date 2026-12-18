import { expect, test } from "bun:test";
import {
  type CachedCollection,
  type CachedList,
  type CachedRecord,
  type CachePlan,
  emptyPlan,
  LocalClock,
  LocalMemory,
  LocalPersistence,
  LocalRemote,
  type NewIntent,
  CachePlanner as planner,
  OutboxReducer as reducer,
  type ScopeStorage,
  type StorageScope,
} from "@kvitbit/ui-port/local";
import {
  LocalEngineTesting,
  makeServer,
  clock as makeTestClock,
  remoteOf,
  USER,
  WS,
  WS2,
} from "@kvitbit/ui-port/testing";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlConnection from "effect/sql/SqlConnection";
import * as Statement from "effect/sql/Statement";
import { database } from "../testing/sqlite";
import { sqlitePersistence } from "./sqlite-persistence";

const ws1: StorageScope = { _tag: "Workspace", userId: USER, workspaceId: WS };
const ws2: StorageScope = { _tag: "Workspace", userId: USER, workspaceId: WS2 };
const NOW = 1_700_000_000_000;

const WHITESPACE = /\s+/g;
const DML_SQL = /^(SELECT|UPDATE|DELETE)\b/i;
const SCOPES_SELECT = /^SELECT\s+scope_key\s+FROM\s+local_scope\b/i;
const SCAN_WORD = /\bSCAN\b/;

const AUDITED_TABLES = [
  "cache_record",
  "cache_list",
  "cache_member",
  "cache_checkpoint",
  "local_intent",
  "local_session",
] as const;

type SqlParams = Parameters<SqlConnection.Connection["execute"]>[1];

interface CapturedStatement {
  readonly sql: string;
  readonly params: SqlParams;
  readonly rows: number;
}

interface QueryPlanEntry {
  readonly sql: string;
  readonly detail: string;
}

interface PointReadSummary {
  readonly payloads: {
    readonly hit: number;
    readonly miss: number;
    readonly listHit: number;
    readonly listMiss: number;
    readonly checkpoint: number;
    readonly coverage: number;
  };
  readonly found: {
    readonly hit: boolean;
    readonly miss: boolean;
    readonly listHit: boolean;
    readonly listMiss: boolean;
    readonly checkpoint: boolean;
    readonly markers: number;
  };
  readonly writes: ReadonlyArray<Record<string, number>>;
  readonly unindexed: ReadonlyArray<string>;
  readonly checked: number;
}

const normalizeSql = (sql: string) => Str.trim(Str.replace(WHITESPACE, " ")(sql));

const isQueryPlanStatement = (sql: string) => {
  const normalized = normalizeSql(sql);
  return DML_SQL.test(normalized) && !SCOPES_SELECT.test(normalized);
};

const isApplicationSql = (sql: string) =>
  !Str.startsWith("BEGIN")(sql) && sql !== "COMMIT" && !Str.startsWith("PRAGMA")(sql);

const installAuditTriggers = Effect.fnUntraced(function* (raw: SqlClient.SqlClient) {
  yield* raw.unsafe("CREATE TEMP TABLE _audit (tbl TEXT NOT NULL, op TEXT NOT NULL)");
  for (const tbl of AUDITED_TABLES) {
    for (const op of ["INSERT", "UPDATE", "DELETE"] as const) {
      yield* raw.unsafe(
        `CREATE TEMP TRIGGER _audit_${tbl}_${op} AFTER ${op} ON ${tbl} BEGIN INSERT INTO _audit VALUES ('${tbl}', '${op}'); END`,
      );
    }
  }
});

const readAuditWrites = Effect.fnUntraced(function* (raw: SqlClient.SqlClient) {
  const rows = yield* raw.unsafe<{ tbl: string; op: string; n: number }>(
    "SELECT tbl, op, count(*) AS n FROM _audit GROUP BY tbl, op ORDER BY tbl, op",
  );
  const writes: Record<string, number> = {};
  for (const row of rows) writes[`${row.tbl}:${row.op}`] = row.n;
  return writes;
});

const explainPlan = Effect.fnUntraced(function* (
  reader: SqlClient.SqlClient,
  stmt: CapturedStatement,
) {
  const rows = yield* reader.unsafe<{ detail: string }>(
    `EXPLAIN QUERY PLAN ${stmt.sql}`,
    stmt.params,
  );
  return Arr.join(
    Arr.map(rows, (row) => row.detail),
    " | ",
  );
});

const inspectPlans = Effect.fnUntraced(function* (
  reader: SqlClient.SqlClient,
  statements: ReadonlyArray<CapturedStatement>,
) {
  const checked = Arr.filter(statements, (stmt) => isQueryPlanStatement(stmt.sql));
  const plans: QueryPlanEntry[] = [];
  const unindexed: string[] = [];
  for (const stmt of checked) {
    const sql = normalizeSql(stmt.sql);
    const detail = yield* explainPlan(reader, stmt);
    plans.push({ sql, detail });
    if (
      !Str.includes("SEARCH")(detail) ||
      SCAN_WORD.test(detail) ||
      Str.includes("USE TEMP B-TREE")(detail)
    ) {
      unindexed.push(`${sql} => ${detail}`);
    }
  }
  return { checked: checked.length, unindexed, plans };
});

const makeObserver = Effect.fnUntraced(function* (
  raw: SqlClient.SqlClient,
  reader: SqlClient.SqlClient,
) {
  const statements: CapturedStatement[] = [];
  let payloads = 0;
  const wrapped = yield* SqlClient.make({
    driver: "sqlite",
    spanAttributes: [],
    acquirer: raw.reserve.pipe(
      Effect.map((conn) => ({
        ...conn,
        execute: (sql, params, transformRows) =>
          conn.execute(sql, params, transformRows).pipe(
            Effect.tap((rows) =>
              Effect.sync(() => {
                statements.push({ sql, params, rows: rows.length });
                for (const row of rows) {
                  if (Predicate.isObject(row) && "payload" in row) payloads++;
                }
              }),
            ),
          ),
      })),
    ),
    compiler: Statement.makeCompilerSqlite(),
  }).pipe(Effect.provide(Reactivity.layer));
  const persistence = yield* sqlitePersistence(wrapped);
  // Match production PRAGMA foreign_keys = ON so EXPLAIN QUERY PLAN includes FK cascade lookups.
  yield* reader.unsafe("PRAGMA foreign_keys = ON");
  yield* installAuditTriggers(raw);

  const measure = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      yield* raw.unsafe("DELETE FROM _audit");
      statements.length = 0;
      const before = payloads;
      const result = yield* work;
      const decoded = payloads - before;
      const writes = yield* readAuditWrites(raw);
      const executed = Arr.filter(statements, (stmt) => isApplicationSql(stmt.sql));
      return { result, payloads: decoded, writes, statements: executed };
    });

  return { persistence, measure };
});

const makeRecord = (
  collection: CachedRecord["collection"],
  id: string,
  revision = 1,
): CachedRecord => ({
  collection,
  id,
  revision,
  body: { id, revision, label: `${collection}-${id}` },
  stale: false,
  storedAt: NOW,
});

const makePage = (
  collection: CachedCollection,
  key: string,
  ids: ReadonlyArray<string>,
  nextCursor: string | null = null,
): CachedList => ({
  collection,
  key,
  ids,
  body: { items: Arr.map(ids, (id) => ({ id })), nextCursor },
  tag: "tag-1",
  storedAt: NOW,
  stale: false,
});

const makePages = (
  collection: CachedCollection,
  prefix: string,
  ids: ReadonlyArray<string>,
  pageSize: number,
): ReadonlyArray<CachedList> =>
  Arr.map(Arr.chunksOf(ids, pageSize), (chunk, idx) =>
    makePage(collection, `${prefix}-${idx}`, chunk),
  );

const makeIntent = (scope: StorageScope, id: string, aggregate: string): NewIntent => ({
  id,
  scope,
  kind: "contacts.update",
  requestKey: `rk-${id}`,
  payload: { name: `Updated ${id}` },
  target: { _tag: "Server", id: aggregate },
  aggregate,
  expectedRevision: 1,
});

const enqueueMany = Effect.fnUntraced(function* (
  db: ScopeStorage,
  scope: StorageScope,
  count: number,
  prefix: string,
) {
  yield* db.updateOutbox((rows) => {
    let next = rows;
    for (let i = 0; i < count; i++) {
      next = reducer.enqueue(next, makeIntent(scope, `${prefix}-${i}`, `c-${i}`), NOW + i).outbox;
    }
    return [next, undefined];
  });
});

const seedWorkspace = Effect.fnUntraced(function* (
  db: ScopeStorage,
  options: { readonly docs: number; readonly pageSize: number; readonly contacts: number },
) {
  const docIds = Arr.makeBy(options.docs, (i) => `doc-${i}`);
  const contactIds = Arr.makeBy(options.contacts, (i) => `con-${i}`);
  const plan: CachePlan = {
    ...planner.planCheckpoint("cur-0", "tag-1", NOW),
    putRecords: [
      ...Arr.map(docIds, (id) => makeRecord("documents", id)),
      ...Arr.map(contactIds, (id) => makeRecord("contacts", id)),
      {
        collection: "lookups",
        id: "v1",
        revision: 1,
        body: { workspace: { tag: "t1", body: { name: "Demo" } } },
        stale: false,
        storedAt: NOW,
      },
    ],
    putLists: [
      ...makePages("documents", "p", docIds, options.pageSize),
      ...makePages("contacts", "cp", contactIds, 10),
    ],
  };
  yield* db.commitCache(plan);
});

const EXPECTED_PLAN_RULES: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  [
    "FROM cache_record WHERE scope_key=? AND collection=? AND id=?",
    ["SEARCH cache_record USING PRIMARY KEY (scope_key=? AND collection=? AND id=?)"],
  ],
  [
    "FROM cache_list WHERE scope_key=? AND collection=? AND page=?",
    ["SEARCH cache_list USING PRIMARY KEY (scope_key=? AND collection=? AND page=?)"],
  ],
  [
    "FROM cache_checkpoint WHERE scope_key=?",
    ["SEARCH cache_checkpoint USING PRIMARY KEY (scope_key=?)"],
  ],
  [
    "UPDATE cache_record SET invalidated=1",
    ["SEARCH cache_record USING PRIMARY KEY (scope_key=? AND collection=? AND id=?)"],
  ],
  [
    "DELETE FROM cache_record WHERE scope_key=? AND collection=? AND id=?",
    ["SEARCH cache_record USING PRIMARY KEY (scope_key=? AND collection=? AND id=?)"],
  ],
  [
    "UPDATE cache_list SET invalidated=1",
    ["SEARCH cache_list USING PRIMARY KEY (scope_key=? AND collection=?)"],
  ],
  [
    "SELECT page FROM cache_member",
    [
      "SEARCH cache_member USING COVERING INDEX cache_reverse (scope_key=? AND collection=? AND id=?)",
      "SEARCH cache_list USING PRIMARY KEY (scope_key=? AND collection=? AND page=?)",
    ],
  ],
  [
    "FROM local_intent WHERE lifetime=? ORDER BY seq",
    ["SEARCH local_intent USING INDEX sqlite_autoindex_local_intent_2 (lifetime=?)"],
  ],
  [
    "DELETE FROM local_intent WHERE lifetime=? AND id=?",
    ["SEARCH local_intent USING PRIMARY KEY (lifetime=? AND id=?)"],
  ],
  [
    "FROM local_session WHERE lifetime=? AND scope_key=?",
    ["SEARCH local_session USING INTEGER PRIMARY KEY (rowid=?)"],
  ],
  [
    "DELETE FROM local_scope WHERE scope_key=?",
    [
      "SEARCH local_scope USING PRIMARY KEY (scope_key=?)",
      "SEARCH cache_record USING PRIMARY KEY (scope_key=?)",
      "SEARCH cache_list USING PRIMARY KEY (scope_key=?)",
    ],
  ],
];

const missingPlanExpectations = (plans: ReadonlyArray<QueryPlanEntry>) => {
  const missing: string[] = [];
  for (const [needle, fragments] of EXPECTED_PLAN_RULES) {
    const found = Arr.findFirst(plans, (entry) => Str.includes(needle)(entry.sql));
    if (Option.isNone(found)) {
      missing.push(`missing statement: ${needle}`);
      continue;
    }
    for (const fragment of fragments) {
      if (!Str.includes(fragment)(found.value.detail)) {
        missing.push(`${needle}: expected ${fragment}, got ${found.value.detail}`);
      }
    }
  }
  return missing;
};

test("query plans across cache, outbox and session operations use indexes without table scans", () =>
  database(
    Effect.fnUntraced(function* (raw, reader) {
      const { persistence, measure } = yield* makeObserver(raw, reader);
      const db1 = yield* persistence.open(ws1);
      const db2 = yield* persistence.open(ws2);
      yield* seedWorkspace(db1, { docs: 120, pageSize: 20, contacts: 40 });
      yield* seedWorkspace(db2, { docs: 40, pageSize: 20, contacts: 20 });
      yield* enqueueMany(db1, ws1, 12, "i");

      const captured: CapturedStatement[] = [];
      const record = <A, E>(work: Effect.Effect<A, E>) =>
        measure(work).pipe(Effect.tap((m) => Effect.sync(() => captured.push(...m.statements))));

      yield* record(db1.readRecord("documents", "doc-10"));
      yield* record(db1.readList("documents", "p-0"));
      yield* record(db1.readCheckpoint);
      yield* record(db1.readCoverage("backfill:v1"));
      yield* record(
        db1.commitCache(planner.planRecord("documents", "doc-10", 2, { id: "doc-10" }, NOW + 1)),
      );
      yield* record(
        db1.commitCache(
          planner.planChanges(
            {
              _tag: "Page",
              changes: [
                { seq: 1, collection: "documents", id: "doc-11", op: "upsert", revision: 2 },
                { seq: 2, collection: "documents", id: "doc-12", op: "delete", revision: 2 },
              ],
              nextCursor: "cur-1",
              hasMore: false,
              tag: "tag-2",
            },
            "cur-0",
            NOW + 2,
          ),
        ),
      );
      yield* record(db1.readOutbox);
      yield* record(db1.updateOutbox((rows) => [reducer.begin(rows, "i-0", NOW + 3), undefined]));
      yield* record(db1.updateLostAt(() => Option.some(NOW + 4)));
      yield* record(db1.readLostAt);
      yield* record(db1.readConfirmations);
      yield* record(db2.wipeCache);
      yield* record(persistence.drop(ws2));

      const beforeAnalyze = yield* inspectPlans(reader, captured);
      expect(beforeAnalyze.checked).toBeGreaterThan(0);
      expect(beforeAnalyze.unindexed).toEqual([]);
      expect(missingPlanExpectations(beforeAnalyze.plans)).toEqual([]);

      yield* raw.unsafe("ANALYZE");
      const afterAnalyze = yield* inspectPlans(reader, captured);
      expect(afterAnalyze.unindexed).toEqual([]);
      expect(missingPlanExpectations(afterAnalyze.plans)).toEqual([]);
    }),
  ));

const measurePointReadsAtScale = (docs: number, pageSize: number) => {
  let summary: PointReadSummary = {
    payloads: { hit: 0, miss: 0, listHit: 0, listMiss: 0, checkpoint: 0, coverage: 0 },
    found: {
      hit: false,
      miss: false,
      listHit: false,
      listMiss: false,
      checkpoint: false,
      markers: 0,
    },
    writes: [],
    unindexed: [],
    checked: 0,
  };
  return database(
    Effect.fnUntraced(function* (raw, reader) {
      const { persistence, measure } = yield* makeObserver(raw, reader);
      const db1 = yield* persistence.open(ws1);
      const db2 = yield* persistence.open(ws2);
      yield* seedWorkspace(db1, { docs, pageSize, contacts: Math.floor(docs / 4) });
      yield* seedWorkspace(db2, { docs: 100, pageSize: 25, contacts: 40 });
      yield* db1.commitCache({
        ...emptyPlan,
        putLists: [
          makePage("documents", "backfill:v1", []),
          makePage("contacts", "backfill:v1", []),
        ],
      });

      const hit = yield* measure(db1.readRecord("documents", `doc-${Math.floor(docs / 2)}`));
      const miss = yield* measure(db1.readRecord("documents", "doc-missing"));
      const listHit = yield* measure(db1.readList("documents", "p-1"));
      const listMiss = yield* measure(db1.readList("documents", "p-missing"));
      const checkpoint = yield* measure(db1.readCheckpoint);
      const coverage = yield* measure(db1.readCoverage("backfill:v1"));

      const runs = [hit, miss, listHit, listMiss, checkpoint, coverage];
      const allStatements = Arr.flatMap(runs, (run) => run.statements);
      const plans = yield* inspectPlans(reader, allStatements);
      summary = {
        payloads: {
          hit: hit.payloads,
          miss: miss.payloads,
          listHit: listHit.payloads,
          listMiss: listMiss.payloads,
          checkpoint: checkpoint.payloads,
          coverage: coverage.payloads,
        },
        found: {
          hit: Option.isSome(hit.result),
          miss: Option.isSome(miss.result),
          listHit: Option.isSome(listHit.result),
          listMiss: Option.isSome(listMiss.result),
          checkpoint: Option.isSome(checkpoint.result),
          markers: coverage.result.markers.length,
        },
        writes: Arr.map(runs, (run) => run.writes),
        unindexed: plans.unindexed,
        checked: plans.checked,
      };
    }),
  ).then(() => summary);
};

test("indexed point reads decode only requested rows independent of workspace size and sibling scopes", async () => {
  const small = await measurePointReadsAtScale(100, 25);
  const large = await measurePointReadsAtScale(1200, 50);
  const expectedPayloads = { hit: 1, miss: 0, listHit: 1, listMiss: 0, checkpoint: 1, coverage: 3 };
  const expectedFound = {
    hit: true,
    miss: false,
    listHit: true,
    listMiss: false,
    checkpoint: true,
    markers: 2,
  };
  for (const run of [small, large]) {
    expect(run.payloads).toEqual(expectedPayloads);
    expect(run.found).toEqual(expectedFound);
    expect(run.writes).toEqual([{}, {}, {}, {}, {}, {}]);
    expect(run.unindexed).toEqual([]);
    expect(run.checked).toBeGreaterThan(0);
  }
});

test("single record, list page, feed and outbox edits avoid full workspace rewrites", () =>
  database(
    Effect.fnUntraced(function* (raw, reader) {
      const { persistence, measure } = yield* makeObserver(raw, reader);
      const db1 = yield* persistence.open(ws1);
      const db2 = yield* persistence.open(ws2);
      yield* seedWorkspace(db1, { docs: 400, pageSize: 25, contacts: 100 });
      yield* seedWorkspace(db2, { docs: 50, pageSize: 25, contacts: 20 });
      yield* enqueueMany(db1, ws1, 25, "w1");
      yield* enqueueMany(db2, ws2, 25, "w2");

      // 1. Single record update touches 1 cache_record row and decodes only the checkpoint guard.
      const singleUpsert = yield* measure(
        db1.commitCache(
          planner.planRecord("documents", "doc-42", 2, { id: "doc-42", v: 2 }, NOW + 1),
        ),
      );
      expect(singleUpsert.payloads).toBe(1);
      expect(singleUpsert.writes).toEqual({ "cache_record:UPDATE": 1 });

      // 2. Lower revision is a zero-write no-op.
      const lowerRev = yield* measure(
        db1.commitCache(
          planner.planRecord("documents", "doc-42", 1, { id: "doc-42", v: 1 }, NOW + 2),
        ),
      );
      expect(lowerRev.payloads).toBe(1);
      expect(lowerRev.writes).toEqual({});
      const keptDoc = yield* db1.readRecord("documents", "doc-42");
      expect(Option.getOrUndefined(keptDoc)?.revision).toBe(2);

      // 3. Replacing 1 list page touches only that page and its 25 members.
      const pageIds = Arr.makeBy(25, (i) => `doc-${i}`);
      const singlePage = yield* measure(
        db1.commitCache({ ...emptyPlan, putLists: [makePage("documents", "p-0", pageIds)] }),
      );
      expect(singlePage.payloads).toBe(1);
      expect(singlePage.writes).toEqual({
        "cache_list:DELETE": 1,
        "cache_list:INSERT": 1,
        "cache_member:DELETE": 25,
        "cache_member:INSERT": 25,
      });

      // 4. Single feed upsert marks 1 record and only fresh lists of that collection (not contacts/ws2).
      const feedUpsert1 = yield* measure(
        db1.commitCache(
          planner.planChanges(
            {
              _tag: "Page",
              changes: [
                { seq: 1, collection: "documents", id: "doc-50", op: "upsert", revision: 2 },
              ],
              nextCursor: "cur-1",
              hasMore: false,
              tag: "tag-2",
            },
            "cur-0",
            NOW + 3,
          ),
        ),
      );
      expect(feedUpsert1.payloads).toBe(1);
      expect(feedUpsert1.writes).toEqual({
        "cache_checkpoint:UPDATE": 1,
        "cache_list:UPDATE": 16,
        "cache_record:UPDATE": 1,
      });

      // Second feed upsert while documents lists are already stale writes 0 list rows.
      const feedUpsert2 = yield* measure(
        db1.commitCache(
          planner.planChanges(
            {
              _tag: "Page",
              changes: [
                { seq: 2, collection: "documents", id: "doc-51", op: "upsert", revision: 2 },
              ],
              nextCursor: "cur-2",
              hasMore: false,
              tag: "tag-3",
            },
            "cur-1",
            NOW + 4,
          ),
        ),
      );
      expect(feedUpsert2.payloads).toBe(1);
      expect(feedUpsert2.writes).toEqual({
        "cache_checkpoint:UPDATE": 1,
        "cache_record:UPDATE": 1,
      });

      // 5. Single outbox edits rewrite only the changed intent and never read sibling scopes.
      const added = yield* measure(
        db1.updateOutbox((rows) => {
          const next = reducer.enqueue(rows, makeIntent(ws1, "w1-new", "c-new"), NOW + 5);
          return [next.outbox, next.intent];
        }),
      );
      expect(added.writes).toEqual({ "local_intent:INSERT": 1 });
      const readAdded = Arr.findFirst(added.statements, (s) =>
        Str.includes("FROM local_intent")(s.sql),
      );
      expect(Option.map(readAdded, (s) => s.rows)).toEqual(Option.some(25));

      const claimed = yield* measure(
        db1.updateOutbox((rows) => [reducer.begin(rows, "w1-0", NOW + 6), undefined]),
      );
      expect(claimed.writes).toEqual({ "local_intent:DELETE": 1, "local_intent:INSERT": 1 });

      const settled = yield* measure(
        db1.updateOutbox((rows) => [
          Arr.filter(rows, (row) => row.id !== "w1-0"),
          undefined,
          [{ intentId: "w1-0", collection: "expenses", id: "e-0", revision: 2 }],
        ]),
      );
      expect(settled.writes).toEqual({ "local_intent:DELETE": 1, "local_session:UPDATE": 1 });

      const planCheck = yield* inspectPlans(
        reader,
        Arr.flatMap(
          [singleUpsert, singlePage, feedUpsert1, added, claimed, settled],
          (run) => run.statements,
        ),
      );
      expect(planCheck.checked).toBeGreaterThan(0);
      expect(planCheck.unindexed).toEqual([]);

      // Sibling scope and unaffected collections stay untouched.
      const contactsPage = yield* db1.readList("contacts", "cp-0");
      const siblingPage = yield* db2.readList("documents", "p-0");
      const siblingOutbox = yield* db2.readOutbox;
      expect(Option.getOrUndefined(contactsPage)?.stale).toBe(false);
      expect(Option.getOrUndefined(siblingPage)?.stale).toBe(false);
      expect(siblingOutbox).toHaveLength(25);
    }),
  ));

test("lookup reads, updates and generation races touch only affected lookup rows", () =>
  database(
    Effect.fnUntraced(function* (raw, reader) {
      const { persistence, measure } = yield* makeObserver(raw, reader);
      const db1 = yield* persistence.open(ws1);
      const db2 = yield* persistence.open(ws2);
      yield* seedWorkspace(db1, { docs: 400, pageSize: 25, contacts: 100 });
      yield* seedWorkspace(db2, { docs: 50, pageSize: 25, contacts: 20 });
      yield* db1.commitCache({
        ...emptyPlan,
        putRecords: [
          {
            collection: "lookups",
            id: "alt-a",
            revision: 1,
            body: { a: 1 },
            stale: false,
            storedAt: NOW,
          },
          {
            collection: "lookups",
            id: "alt-b",
            revision: 1,
            body: { b: 1 },
            stale: false,
            storedAt: NOW,
          },
        ],
      });

      const readLookup = yield* measure(db1.readRecord("lookups", "v1"));
      expect(readLookup.payloads).toBe(1);
      expect(readLookup.writes).toEqual({});

      // Single lookup update reads only checkpoint + target lookup row and writes 1 row.
      const single = yield* measure(
        db1.commitCache(
          planner.planRecord("lookups", "v1", 2, { workspace: { tag: "t2", body: {} } }, NOW + 1),
        ),
      );
      expect(single.payloads).toBe(2);
      expect(single.writes).toEqual({ "cache_record:UPDATE": 1 });

      // Batch of 3 lookup updates scales strictly with affected lookups (1 checkpoint + 3 reads, 3 writes).
      const batch = yield* measure(
        db1.commitCache({
          ...emptyPlan,
          putRecords: [
            {
              collection: "lookups",
              id: "v1",
              revision: 3,
              body: { v: 3 },
              stale: false,
              storedAt: NOW + 2,
            },
            {
              collection: "lookups",
              id: "alt-a",
              revision: 2,
              body: { a: 2 },
              stale: false,
              storedAt: NOW + 2,
            },
            {
              collection: "lookups",
              id: "alt-b",
              revision: 2,
              body: { b: 2 },
              stale: false,
              storedAt: NOW + 2,
            },
          ],
        }),
      );
      expect(batch.payloads).toBe(4);
      expect(batch.writes).toEqual({ "cache_record:UPDATE": 3 });

      // Generation race redacts only the raced lookup row.
      const race = yield* measure(
        db1.commitCache(planner.planRecord("lookups", "v1", 3, { v: 99 }, NOW + 3)),
      );
      expect(race.payloads).toBe(2);
      expect(race.writes).toEqual({ "cache_record:UPDATE": 1 });
      const redactedRow = yield* db1.readRecord("lookups", "v1");
      expect(Option.getOrUndefined(redactedRow)).toMatchObject({
        revision: 3,
        body: null,
        stale: true,
      });

      // Missing lookup with non-initial generation writes 0 rows.
      const missingRace = yield* measure(
        db1.commitCache(planner.planRecord("lookups", "missing", 2, { x: 1 }, NOW + 4)),
      );
      expect(missingRace.payloads).toBe(1);
      expect(missingRace.writes).toEqual({});
      const missingRow = yield* db1.readRecord("lookups", "missing");
      expect(Option.isNone(missingRow)).toBe(true);

      const planCheck = yield* inspectPlans(
        reader,
        Arr.flatMap([readLookup, single, batch, race, missingRace], (run) => run.statements),
      );
      expect(planCheck.checked).toBeGreaterThan(0);
      expect(planCheck.unindexed).toEqual([]);

      // Sibling lookups and sibling workspace remain untouched.
      const altA = yield* db1.readRecord("lookups", "alt-a");
      const siblingLookup = yield* db2.readRecord("lookups", "v1");
      expect(Option.getOrUndefined(altA)?.body).toEqual({ a: 2 });
      expect(Option.getOrUndefined(siblingLookup)?.revision).toBe(1);
    }),
  ));

test("tombstone deletes and reverse-index list drops scale with affected pages and members", () =>
  database(
    Effect.fnUntraced(function* (raw, reader) {
      const { persistence, measure } = yield* makeObserver(raw, reader);
      const db1 = yield* persistence.open(ws1);
      const db2 = yield* persistence.open(ws2);
      yield* seedWorkspace(db1, { docs: 500, pageSize: 25, contacts: 100 });
      yield* seedWorkspace(db2, { docs: 50, pageSize: 25, contacts: 20 });
      yield* db1.commitCache({
        ...emptyPlan,
        putRecords: [makeRecord("documents", "doc-orphan")],
        putLists: [
          makePage("documents", "f-1", ["doc-50", "doc-51", "doc-52", "doc-53"]),
          makePage("documents", "f-2", [
            "doc-50",
            "doc-60",
            "doc-61",
            "doc-62",
            "doc-63",
            "doc-64",
          ]),
          makePage("documents", "f-3", ["doc-75", "doc-76", "doc-77", "doc-78", "doc-79"]),
        ],
      });

      // 1. Tombstone in 0 lists deletes only the record (0 list/member writes, 0 record/list decodes).
      const orphan = yield* measure(
        db1.commitCache({
          ...emptyPlan,
          deleteRecords: [{ collection: "documents", id: "doc-orphan" }],
          dropListsWith: [{ collection: "documents", id: "doc-orphan" }],
        }),
      );
      expect(orphan.payloads).toBe(1);
      expect(orphan.writes).toEqual({ "cache_record:DELETE": 1 });

      // 2. Tombstone in 1 list (p-0 with 25 items) drops only p-0 and its 25 members.
      const oneList = yield* measure(
        db1.commitCache({
          ...emptyPlan,
          deleteRecords: [{ collection: "documents", id: "doc-10" }],
          dropListsWith: [{ collection: "documents", id: "doc-10" }],
        }),
      );
      expect(oneList.payloads).toBe(1);
      expect(oneList.writes).toEqual({
        "cache_list:DELETE": 1,
        "cache_member:DELETE": 25,
        "cache_record:DELETE": 1,
      });

      // 3. Tombstone in 3 lists (p-2[25] + f-1[4] + f-2[6] = 35 members) drops only those 3 pages.
      const threeLists = yield* measure(
        db1.commitCache({
          ...emptyPlan,
          deleteRecords: [{ collection: "documents", id: "doc-50" }],
          dropListsWith: [{ collection: "documents", id: "doc-50" }],
        }),
      );
      expect(threeLists.payloads).toBe(1);
      expect(threeLists.writes).toEqual({
        "cache_list:DELETE": 3,
        "cache_member:DELETE": 35,
        "cache_record:DELETE": 1,
      });

      // 4. Tombstone for an absent record writes 0 rows.
      const absent = yield* measure(
        db1.commitCache({
          ...emptyPlan,
          deleteRecords: [{ collection: "documents", id: "doc-missing" }],
          dropListsWith: [{ collection: "documents", id: "doc-missing" }],
        }),
      );
      expect(absent.payloads).toBe(1);
      expect(absent.writes).toEqual({});

      // 5. Feed tombstone (doc-75 in p-3[25] + f-3[5] = 30 members): drops 2 pages, marks remaining
      // fresh documents pages stale without touching contacts or ws2.
      const feedDelete1 = yield* measure(
        db1.commitCache(
          planner.planChanges(
            {
              _tag: "Page",
              changes: [
                { seq: 1, collection: "documents", id: "doc-75", op: "delete", revision: 2 },
              ],
              nextCursor: "cur-1",
              hasMore: false,
              tag: "tag-2",
            },
            "cur-0",
            NOW + 1,
          ),
        ),
      );
      expect(feedDelete1.payloads).toBe(1);
      expect(feedDelete1.writes).toEqual({
        "cache_checkpoint:UPDATE": 1,
        "cache_list:DELETE": 2,
        "cache_list:UPDATE": 19,
        "cache_member:DELETE": 30,
        "cache_record:DELETE": 1,
      });

      // Second feed tombstone (doc-100 in p-4[25]) while documents lists are already stale writes 0 list updates.
      const feedDelete2 = yield* measure(
        db1.commitCache(
          planner.planChanges(
            {
              _tag: "Page",
              changes: [
                { seq: 2, collection: "documents", id: "doc-100", op: "delete", revision: 2 },
              ],
              nextCursor: "cur-2",
              hasMore: false,
              tag: "tag-3",
            },
            "cur-1",
            NOW + 2,
          ),
        ),
      );
      expect(feedDelete2.payloads).toBe(1);
      expect(feedDelete2.writes).toEqual({
        "cache_checkpoint:UPDATE": 1,
        "cache_list:DELETE": 1,
        "cache_member:DELETE": 25,
        "cache_record:DELETE": 1,
      });

      const planCheck = yield* inspectPlans(
        reader,
        Arr.flatMap([orphan, oneList, threeLists, feedDelete1], (run) => run.statements),
      );
      expect(planCheck.checked).toBeGreaterThan(0);
      expect(planCheck.unindexed).toEqual([]);
      const reverseDrop = Arr.findFirst(planCheck.plans, (entry) =>
        Str.includes("SELECT page FROM cache_member")(entry.sql),
      );
      expect(
        Option.map(reverseDrop, (entry) => entry.detail).pipe(Option.getOrElse(() => "")),
      ).toContain(
        "SEARCH cache_member USING COVERING INDEX cache_reverse (scope_key=? AND collection=? AND id=?)",
      );

      // Unaffected collections, unaffected pages and sibling workspace are intact.
      const intactPage = yield* db1.readList("documents", "p-1");
      const contactsPage = yield* db1.readList("contacts", "cp-0");
      const siblingRecord = yield* db2.readRecord("documents", "doc-10");
      const siblingPage = yield* db2.readList("documents", "p-0");
      expect(Option.isSome(intactPage)).toBe(true);
      expect(Option.getOrUndefined(contactsPage)?.stale).toBe(false);
      expect(Option.isSome(siblingRecord)).toBe(true);
      expect(Option.isSome(siblingPage)).toBe(true);
    }),
  ));

const contactUuid = (i: number) => `01930000-0000-7000-8000-${Str.padStart(12, "0")(String(i))}`;

const makeContactBody = (i: number) => ({
  id: contactUuid(i),
  roles: ["customer"],
  name: i % 10 === 0 ? `Alpha Client ${i}` : `Beta Client ${i}`,
  ico: null,
  dic: null,
  legalForm: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: [],
  phone: null,
  note: null,
  defaults: {},
  registryFetchedAt: null,
  archived: false,
  revision: 1,
});

const makeCanonicalContactPages = (
  pageCount: number,
  pageSize: number,
): ReadonlyArray<CachedList> =>
  Arr.makeBy(pageCount, (p) => {
    const ids = Arr.makeBy(pageSize, (k) => contactUuid(p * pageSize + k));
    const items = Arr.makeBy(pageSize, (k) => makeContactBody(p * pageSize + k));
    const cursor = p === 0 ? null : `c-${p}`;
    const nextCursor = p + 1 < pageCount ? `c-${p + 1}` : null;
    return {
      collection: "contacts",
      key: planner.listKey(planner.defaultQuery("contacts", cursor)),
      ids,
      body: { items, nextCursor },
      tag: "tag-1",
      storedAt: NOW,
      stale: false,
    };
  });

const seedEngineFixture = Effect.fnUntraced(function* (
  persistence: Effect.Success<ReturnType<typeof sqlitePersistence>>,
) {
  const db1 = yield* persistence.open(ws1);
  const db2 = yield* persistence.open(ws2);
  yield* db1.commitCache({
    ...planner.planCheckpoint("cur-1", "tag-1", NOW),
    putRecords: [
      ...Arr.makeBy(200, (i) => ({
        collection: "contacts" as const,
        id: contactUuid(i),
        revision: 1,
        body: makeContactBody(i),
        stale: false,
        storedAt: NOW,
      })),
      ...Arr.makeBy(200, (i) => makeRecord("documents", `doc-${i}`)),
      {
        collection: "lookups",
        id: "v1",
        revision: 1,
        body: { templates: { tag: "t1", body: [] } },
        stale: false,
        storedAt: NOW,
      },
    ],
    putLists: makeCanonicalContactPages(4, 50),
  });
  yield* db2.commitCache({
    ...planner.planCheckpoint("cur-1", "tag-1", NOW),
    putRecords: Arr.makeBy(100, (i) => ({
      collection: "contacts" as const,
      id: `other-${i}`,
      revision: 1,
      body: makeContactBody(i),
      stale: false,
      storedAt: NOW,
    })),
  });
  yield* enqueueMany(db1, ws1, 10, "pre");
});

const startOfflineEngine = Effect.fnUntraced(function* (
  persistence: Effect.Success<ReturnType<typeof sqlitePersistence>>,
) {
  const origin = yield* LocalMemory.makeOrigin;
  const clock = yield* makeTestClock(NOW);
  const server = makeServer();
  server.up = false;
  yield* Ref.set(origin.online, false);
  const remote = yield* remoteOf(server);
  const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
  const engine = yield* LocalEngineTesting.makeEngine.pipe(
    Effect.provideService(LocalPersistence, persistence),
    Effect.provideService(LocalClock, clock),
    Effect.provideService(LocalRemote, remote),
    Effect.provide(ports),
  );
  yield* LocalEngineTesting.makeSession(engine).activate(USER);
  return { engine, store: LocalEngineTesting.makeStore(engine) };
});

test("LocalEngine over SQLite keeps warm reads, #710 indexed queries, lookups and offline edits bounded", () =>
  database((raw, reader) =>
    Effect.gen(function* () {
      const { persistence, measure } = yield* makeObserver(raw, reader);
      const { engine, store } = yield* startOfflineEngine(persistence);
      yield* seedEngineFixture(persistence);

      // 1. Warm point detail read decodes 1 cache_record row and writes nothing.
      const detail = yield* measure(
        store.get({ workspaceId: WS, collection: "contacts", id: contactUuid(42) }),
      );
      expect(detail.result.source).toBe("cache");
      expect(detail.payloads).toBe(1);
      expect(detail.writes).toEqual({});

      // 2. #710 indexed query path: filtered first page and localOffset continuation read only
      // the 4 canonical cache_list pages, reuse 1 QueryIndex, and never query cache_record.
      const query = { role: "customer", text: "Alpha", limit: 10 } as const;
      const firstPage = yield* measure(
        store.list({ workspaceId: WS, collection: "contacts", query }),
      );
      expect(firstPage.result.source).toBe("cache");
      expect(firstPage.result.value.items).toHaveLength(10);
      expect(firstPage.result.nextLocalOffset).toBe(10);
      expect(engine.queryIndexes.size).toBe(1);
      expect(firstPage.payloads).toBe(5);
      expect(firstPage.writes).toEqual({});
      expect(Arr.some(firstPage.statements, (s) => Str.includes("cache_record")(s.sql))).toBe(
        false,
      );

      const secondPage = yield* measure(
        store.list({ workspaceId: WS, collection: "contacts", query, localOffset: 10 }),
      );
      expect(secondPage.result.source).toBe("cache");
      expect(secondPage.result.value.items).toHaveLength(10);
      expect(secondPage.result.nextLocalOffset).toBeUndefined();
      expect(engine.queryIndexes.size).toBe(1);
      expect(secondPage.payloads).toBe(4);
      expect(secondPage.writes).toEqual({});
      expect(Arr.some(secondPage.statements, (s) => Str.includes("cache_record")(s.sql))).toBe(
        false,
      );

      // localAll at offset 0 checks exact+canonical via localList (1) before reading the 4-page chain.
      const allMatches = yield* measure(
        store.list({ workspaceId: WS, collection: "contacts", query, localAll: true }),
      );
      expect(allMatches.result.source).toBe("cache");
      expect(allMatches.result.value.items).toHaveLength(20);
      expect(engine.queryIndexes.size).toBe(1);
      expect(allMatches.payloads).toBe(5);
      expect(allMatches.writes).toEqual({});
      expect(Arr.some(allMatches.statements, (s) => Str.includes("cache_record")(s.sql))).toBe(
        false,
      );

      // 3. Lookup cache hit decodes only the 1 lookup row and writes nothing.
      const lookup = yield* measure(store.lookup({ workspaceId: WS, kind: "templates" }));
      expect(lookup.result).toEqual([]);
      expect(lookup.payloads).toBe(1);
      expect(lookup.writes).toEqual({});

      // 4. Offline single edit: cold target decodes only 1 record (for edit base) and inserts 1 intent;
      // warm target reuses in-memory edit base (0 payload decodes) and inserts 1 intent.
      const coldEdit = yield* measure(
        store.write("contacts.update", {
          workspaceId: WS,
          contactId: contactUuid(43),
          expectedRevision: 1,
          payload: { name: "Updated 43" },
        }),
      );
      expect(coldEdit.result._tag).toBe("Queued");
      expect(coldEdit.payloads).toBe(1);
      expect(coldEdit.writes).toEqual({ "local_intent:INSERT": 1 });

      const warmEdit = yield* measure(
        store.write("contacts.update", {
          workspaceId: WS,
          contactId: contactUuid(42),
          expectedRevision: 1,
          payload: { name: "Updated 42" },
        }),
      );
      expect(warmEdit.result._tag).toBe("Queued");
      expect(warmEdit.payloads).toBe(0);
      expect(warmEdit.writes).toEqual({ "local_intent:INSERT": 1 });

      const planCheck = yield* inspectPlans(
        reader,
        Arr.flatMap(
          [detail, firstPage, secondPage, allMatches, lookup, coldEdit, warmEdit],
          (run) => run.statements,
        ),
      );
      expect(planCheck.checked).toBeGreaterThan(0);
      expect(planCheck.unindexed).toEqual([]);
    }).pipe(Effect.scoped),
  ));
