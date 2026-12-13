import { expect, test } from "bun:test";
import { StorageAborted, StorageQuota } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { statement } from "../../local/sqlite-store";
import { database } from "../../testing/sqlite";
import { type CaptureBoundary, type CaptureSource, importCaptures } from "./capture-import";

const legacy: [string, string][] = [
  ['expense-capture:v1:["user","ws"]', '[{"id":"a"}]'],
  ['expense-capture:v1:["user","other"]', '[{"id":"b"}]'],
  ["kvitbit.capture-lost-at", "1700000000000"],
  ["kvitbit.capture-newest-at", "1700000000500"],
];
const unrelated = ["kvitbit-native:scopes", "preferences", "expense-capture:v2:x"] as const;

const fixture = () => {
  const values = new Map<string, string>([
    ...legacy,
    ...Arr.map(unrelated, (k) => [k, "kept"] as const),
  ]);
  const removed: string[] = [];
  const source: CaptureSource = {
    getAllKeys: () => Promise.resolve([...values.keys()]),
    getItem: (key) => Promise.resolve(values.get(key) ?? null),
    removeItem: (key) => {
      removed.push(key);
      values.delete(key);
      return Promise.resolve();
    },
  };
  return { values, removed, source };
};

const setup = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* statement(
      sql`CREATE TABLE IF NOT EXISTS capture_import (id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, remaining TEXT NOT NULL)`,
    );
    yield* statement(
      sql`CREATE TABLE IF NOT EXISTS capture_row (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)`,
    );
  });

const target = (sql: SqlClient.SqlClient) => {
  let inserts = 0;
  const insert = (key: string, value: string) => {
    inserts++;
    return statement(sql`INSERT INTO capture_row(key, value) VALUES (${key}, ${value})`);
  };
  const verify = (key: string, value: string) =>
    statement(sql`SELECT value FROM capture_row WHERE key = ${key}`).pipe(
      Effect.flatMap(([row]) =>
        row?.["value"] === value
          ? Effect.void
          : Effect.fail(StorageAborted.make({ reason: "mismatch" })),
      ),
    );
  const rows = statement(sql`SELECT key, value FROM capture_row ORDER BY key`).pipe(
    Effect.map(Arr.map((row) => [String(row["key"]), String(row["value"])])),
  );
  const ledger = statement(sql`SELECT phase, remaining FROM capture_import`);
  return { insert, verify, rows, ledger, inserts: () => inserts };
};

const sorted = [...legacy].sort(([a], [b]) => (a < b ? -1 : 1));
const leftovers = Arr.map(unrelated, (k): [string, string] => [k, "kept"]);
const run = (
  sql: SqlClient.SqlClient,
  source: CaptureSource,
  probe?: (step: CaptureBoundary) => Effect.Effect<void, StorageQuota>,
) => {
  const t = target(sql);
  return importCaptures(sql, source, t.insert, t.verify, probe);
};

test("moves every capture key into SQLite, then retires only those keys", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const { values, source } = fixture();
      const t = target(a);
      yield* importCaptures(a, source, t.insert, t.verify);
      const read1 = yield* t.rows;
      expect(read1).toEqual(sorted);
      expect([...values]).toEqual(leftovers);
      const read2 = yield* t.ledger;
      expect(read2).toEqual([{ phase: "done", remaining: "[]" }]);
      // A second start is a no-op.
      yield* importCaptures(a, source, t.insert, t.verify);
      expect(t.inserts()).toBe(legacy.length);
    }),
  ));

const boundaries: readonly CaptureBoundary[] = [
  "discovered",
  "inserted",
  "verified",
  "committed",
  "readback",
  "removed",
  "drained",
];
for (const boundary of boundaries)
  test(`restart after ${boundary} finishes without loss or duplicate inserts`, () =>
    database(
      Effect.fnUntraced(function* (a, b) {
        yield* setup(a);
        const { values, source } = fixture();
        const stop = (step: CaptureBoundary) =>
          step === boundary ? Effect.fail(StorageQuota.make({})) : Effect.void;
        const failed = yield* run(a, source, stop).pipe(Effect.flip);
        expect(failed._tag).toBe("StorageQuota");
        const t = target(b);
        yield* importCaptures(b, source, t.insert, t.verify);
        const read3 = yield* t.rows;
        expect(read3).toEqual(sorted);
        expect([...values]).toEqual(leftovers);
        const read4 = yield* t.ledger;
        expect(read4).toEqual([{ phase: "done", remaining: "[]" }]);
      }),
    ));

test("an interrupted cleanup never resurrects a capture deleted from SQLite", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const { values, source } = fixture();
      const stop = (step: CaptureBoundary) =>
        step === "removed" ? Effect.fail(StorageQuota.make({})) : Effect.void;
      yield* run(a, source, stop).pipe(Effect.flip);
      yield* statement(a`DELETE FROM capture_row WHERE key = 'kvitbit.capture-newest-at'`);
      const t = target(a);
      yield* importCaptures(a, source, t.insert, t.verify);
      expect(t.inserts()).toBe(0);
      const read5 = yield* t.rows;
      expect(Arr.map(read5, ([key]) => key)).not.toContain("kvitbit.capture-newest-at");
      expect([...values]).toEqual(leftovers);
      // Deleted after completion stays deleted too.
      yield* statement(a`DELETE FROM capture_row`);
      yield* importCaptures(a, source, t.insert, t.verify);
      const read6 = yield* t.rows;
      expect(read6).toEqual([]);
    }),
  ));

test("a legacy capture reappearing after completion fails closed and is left untouched", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const { values, source } = fixture();
      yield* run(a, source);
      values.set("kvitbit.capture-lost-at", "1");
      const t = target(a);
      const error = yield* importCaptures(a, source, t.insert, t.verify).pipe(Effect.flip);
      expect(error._tag).toBe("StorageVersionChanged");
      expect(values.get("kvitbit.capture-lost-at")).toBe("1");
      expect(t.inserts()).toBe(0);
    }),
  ));

test("an empty source still closes the ledger, so later legacy writes fail closed", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const values = new Map<string, string>();
      const source: CaptureSource = {
        getAllKeys: () => Promise.resolve([...values.keys()]),
        getItem: (key) => Promise.resolve(values.get(key) ?? null),
        removeItem: (key) => Promise.resolve(values.delete(key)).then(() => undefined),
      };
      const t = target(a);
      yield* importCaptures(a, source, t.insert, t.verify);
      const read7 = yield* t.ledger;
      expect(read7).toEqual([{ phase: "done", remaining: "[]" }]);
      values.set('expense-capture:v1:["late"]', "[]");
      const error = yield* importCaptures(a, source, t.insert, t.verify).pipe(Effect.flip);
      expect(error._tag).toBe("StorageVersionChanged");
      expect(values.size).toBe(1);
    }),
  ));

test("a new legacy key during interrupted cleanup fails closed", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const { values, source } = fixture();
      const stop = (step: CaptureBoundary) =>
        step === "readback" ? Effect.fail(StorageQuota.make({})) : Effect.void;
      yield* run(a, source, stop).pipe(Effect.flip);
      values.set('expense-capture:v1:["new"]', "[]");
      const error = yield* run(a, source).pipe(Effect.flip);
      expect(error._tag).toBe("StorageVersionChanged");
      expect(values.size).toBe(legacy.length + unrelated.length + 1);
    }),
  ));

test("a changed or missing original after commit blocks cleanup", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const { values, source } = fixture();
      const stop = (step: CaptureBoundary) =>
        step === "committed" ? Effect.fail(StorageQuota.make({})) : Effect.void;
      yield* run(a, source, stop).pipe(Effect.flip);
      values.set("kvitbit.capture-lost-at", "changed");
      const edited = yield* run(a, source).pipe(Effect.flip);
      expect(edited._tag).toBe("StorageAborted");
      values.delete("kvitbit.capture-lost-at");
      const missing = yield* run(a, source).pipe(Effect.flip);
      expect(missing._tag).toBe("StorageAborted");
      expect(values.size).toBe(legacy.length + unrelated.length - 1);
      const read8 = yield* target(a).ledger;
      expect(read8).toEqual([
        { phase: "copied", remaining: JSON.stringify(Arr.map(sorted, ([key]) => key)) },
      ]);
    }),
  ));

test("a failed in-transaction verification commits nothing and keeps the originals", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const { values, source } = fixture();
      const t = target(a);
      const reject = () => Effect.fail(StorageAborted.make({ reason: "invalid" }));
      const error = yield* importCaptures(a, source, t.insert, reject).pipe(Effect.flip);
      expect(error._tag).toBe("StorageAborted");
      const read9 = yield* t.rows;
      expect(read9).toEqual([]);
      const read10 = yield* t.ledger;
      expect(read10).toEqual([]);
      expect(values.size).toBe(legacy.length + unrelated.length);
    }),
  ));

test("a key vanishing mid-snapshot or a rejected read commits nothing", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const { values, source } = fixture();
      const t = target(a);
      const vanishing = { ...source, getItem: () => Promise.resolve(null) };
      const gone = yield* importCaptures(a, vanishing, t.insert, t.verify).pipe(Effect.flip);
      expect(gone._tag).toBe("StorageAborted");
      const broken = { ...source, getAllKeys: () => Promise.reject(new Error("io")) };
      const io = yield* importCaptures(a, broken, t.insert, t.verify).pipe(Effect.flip);
      expect(io._tag).toBe("StorageUnavailable");
      const full = { ...source, getItem: () => Promise.reject(new Error("SQLITE_FULL")) };
      const quota = yield* importCaptures(a, full, t.insert, t.verify).pipe(Effect.flip);
      expect(quota._tag).toBe("StorageQuota");
      const read11 = yield* t.rows;
      expect(read11).toEqual([]);
      const read12 = yield* t.ledger;
      expect(read12).toEqual([]);
      expect(values.size).toBe(legacy.length + unrelated.length);
    }),
  ));

test("a corrupt ledger fails closed", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* setup(a);
      const { values, source } = fixture();
      yield* statement(a`INSERT INTO capture_import VALUES (1, 'bogus', '[]')`);
      const error = yield* run(a, source).pipe(Effect.flip);
      expect(error._tag).toBe("StorageVersionChanged");
      yield* statement(a`UPDATE capture_import SET phase='cleanup', remaining='["preferences"]'`);
      const forged = yield* run(a, source).pipe(Effect.flip);
      expect(forged._tag).toBe("StorageVersionChanged");
      expect(values.size).toBe(legacy.length + unrelated.length);
    }),
  ));
