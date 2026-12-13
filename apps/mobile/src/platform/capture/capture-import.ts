import {
  StorageAborted,
  type StorageError,
  StorageQuota,
  StorageUnavailable,
  StorageVersionChanged,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as SqlClient from "effect/sql/SqlClient";
import { statement, transaction } from "../../local/sqlite-store";

/** The AsyncStorage subset the capture handoff reads and retires. */
export interface CaptureSource {
  readonly getAllKeys: () => Promise<readonly string[]>;
  readonly getItem: (key: string) => Promise<string | null>;
  readonly removeItem: (key: string) => Promise<void>;
}
type Write = (key: string, value: string) => Effect.Effect<void, StorageError>;
export type CaptureBoundary =
  | "discovered"
  | "inserted"
  | "verified"
  | "committed"
  | "readback"
  | "removed"
  | "drained";
type Probe = (step: CaptureBoundary) => Effect.Effect<void, StorageError>;
type Entry = readonly [key: string, value: string];
type Database = SqlClient.SqlClient;

const PREFIX = "expense-capture:v1:";
const singletons: ReadonlySet<string> = new Set([
  "kvitbit.capture-lost-at",
  "kvitbit.capture-newest-at",
]);
export const isCaptureKey = (key: string) => Str.startsWith(PREFIX)(key) || singletons.has(key);

const full = /quota|SQLITE_FULL|disk is full|no space left/i;
const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) =>
      cause instanceof Error && full.test(cause.message)
        ? StorageQuota.make({})
        : StorageUnavailable.make({ reason: "Legacy capture storage unavailable. Retry." }),
  }).pipe(Effect.uninterruptible);
const invalid = () =>
  StorageAborted.make({ reason: "Capture upgrade verification failed. Repair storage and retry." });
const changed = () =>
  StorageAborted.make({ reason: "Legacy captures changed during upgrade. Retry." });
// Legacy keys after the ledger closes mean an older writer ran; never merge them.
const incompatible = () => StorageVersionChanged.make({ readOnly: true });

const manifest = Schema.String.pipe(Schema.Array, Schema.fromJsonString);
const Ledger = Schema.Struct({
  phase: Schema.Literals(["copied", "cleanup", "done"]),
  remaining: manifest,
});
type Ledger = typeof Ledger.Type;

const status = Effect.fn("CaptureImport.status")(function* (sql: Database) {
  const rows = yield* statement(sql`SELECT phase, remaining FROM capture_import WHERE id = 1`);
  const [row] = rows;
  if (row === undefined) return null;
  const state = yield* Schema.decodeUnknownEffect(Ledger)(row).pipe(Effect.mapError(incompatible));
  if (
    !Arr.every(state.remaining, isCaptureKey) ||
    (state.phase === "done" && state.remaining.length !== 0)
  )
    return yield* incompatible();
  return state;
});

const legacyKeys = (source: CaptureSource) =>
  call(() => source.getAllKeys()).pipe(
    Effect.map((keys) => Arr.sort(Arr.filter(keys, isCaptureKey), Str.Order)),
  );

const snapshot = Effect.fn("CaptureImport.snapshot")(function* (source: CaptureSource) {
  const keys = yield* legacyKeys(source);
  const entries: Entry[] = [];
  for (const key of keys) {
    const value = yield* call(() => source.getItem(key));
    if (value === null) return yield* changed();
    entries.push([key, value]);
  }
  return entries;
});

const verifyAll = Effect.fn("CaptureImport.verifyAll")(function* (
  entries: readonly Entry[],
  verify: Write,
) {
  for (const [key, value] of entries) yield* verify(key, value);
});

const commit = Effect.fn("CaptureImport.commit")(function* (
  sql: Database,
  entries: readonly Entry[],
  insert: Write,
  verify: Write,
  probe: Probe,
) {
  if ((yield* status(sql)) !== null) return yield* changed();
  for (const [key, value] of entries) {
    yield* insert(key, value);
    yield* probe("inserted");
  }
  yield* verifyAll(entries, verify);
  yield* probe("verified");
  const keys = Arr.map(entries, ([key]) => key);
  const remaining = yield* Schema.encodeEffect(manifest)(keys).pipe(Effect.mapError(invalid));
  // An empty source still records "done" so later legacy writes fail closed.
  const phase = keys.length === 0 ? "done" : "copied";
  yield* statement(
    sql`INSERT INTO capture_import(id, phase, remaining) VALUES (1, ${phase}, ${remaining})`,
  );
});

const advance = (sql: Database, phase: "cleanup" | "done") =>
  statement(
    sql`UPDATE capture_import SET phase = ${phase}, remaining = CASE WHEN ${phase} = 'done' THEN '[]' ELSE remaining END WHERE id = 1`,
  );

const start = Effect.fn("CaptureImport.start")(function* (
  sql: Database,
  source: CaptureSource,
  insert: Write,
  verify: Write,
  probe: Probe,
) {
  const atomic = transaction(sql);
  const existing = yield* atomic(status(sql));
  if (existing !== null) return existing;
  const entries = yield* snapshot(source);
  yield* probe("discovered");
  yield* atomic(commit(sql, entries, insert, verify, probe));
  yield* probe("committed");
  const state = yield* atomic(status(sql));
  if (state === null) return yield* invalid();
  return state;
});

// Committed readback: the originals must still match SQLite before any removal.
const readback = Effect.fn("CaptureImport.readback")(function* (
  sql: Database,
  source: CaptureSource,
  state: Ledger,
  verify: Write,
  probe: Probe,
) {
  const entries = yield* snapshot(source);
  const keys = Arr.map(entries, ([key]) => key);
  if (!Equal.equals(keys, state.remaining)) return yield* invalid();
  yield* transaction(sql)(verifyAll(entries, verify).pipe(Effect.andThen(advance(sql, "cleanup"))));
  yield* probe("readback");
});

// Cleanup never writes to SQLite, so a resumed cleanup cannot resurrect a capture.
const retire = Effect.fn("CaptureImport.retire")(function* (
  sql: Database,
  source: CaptureSource,
  state: Ledger,
  probe: Probe,
) {
  const present = yield* legacyKeys(source);
  if (Arr.some(present, (key) => !state.remaining.includes(key))) return yield* incompatible();
  for (const key of state.remaining) {
    yield* call(() => source.removeItem(key));
    yield* probe("removed");
  }
  if ((yield* legacyKeys(source)).length > 0) return yield* changed();
  yield* probe("drained");
  yield* transaction(sql)(advance(sql, "done"));
});

/**
 * Moves legacy AsyncStorage captures into SQLite. The caller holds the exclusive
 * native lock and owns `capture_import`. Every phase resumes from its ledger row.
 */
export const importCaptures = Effect.fn("CaptureImport.importCaptures")(function* (
  sql: Database,
  source: CaptureSource,
  insert: Write,
  verify: Write,
  probe: Probe = () => Effect.void,
) {
  const state = yield* start(sql, source, insert, verify, probe);
  if (state.phase === "done") {
    if ((yield* legacyKeys(source)).length > 0) return yield* incompatible();
    return;
  }
  if (state.phase === "copied") yield* readback(sql, source, state, verify, probe);
  yield* retire(sql, source, state, probe);
});
