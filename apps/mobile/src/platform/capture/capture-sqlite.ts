import type { StorageError } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqliteLocks } from "../../local/sqlite-lock-factory";
import { checkVersion, statement, transaction } from "../../local/sqlite-store";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { bindCapture, type CaptureBinding } from "./capture-binding";
import { type CaptureSource, importCaptures } from "./capture-import";
import { lost } from "./capture-keys";
import { captureLock } from "./capture-lock";
import { captureRows, invalidCapture, parseSlot, setValue, valueAt } from "./capture-rows";
import { activeCaptureUserId, isCaptureEphemeral } from "./capture-session";

type Database = SqlClient.SqlClient;
type Run = <A>(work: Effect.Effect<A, StorageError>) => Effect.Effect<A, StorageError>;
interface Options {
  readonly source: CaptureSource;
  readonly locks: SqliteLocks;
  readonly valid: Parameters<typeof captureRows>[0]["valid"];
  readonly collect: (user: string, refs: ReadonlySet<string>) => Promise<void>;
  readonly run: Run;
}
const current = "active";
const guard = Effect.fn("Capture.guard")(function* (sql: Database, owner: string) {
  const active = activeCaptureUserId();
  if (
    isCaptureEphemeral() ||
    (active !== null && active !== owner) ||
    (yield* valueAt(sql, current)) !== owner ||
    (yield* valueAt(sql, lost)) !== null
  )
    return yield* invalidCapture();
});

const retire = Effect.fn("Capture.retire")(function* (
  sql: Database,
  keep: string | null,
  shared: boolean,
) {
  if (keep === null) {
    yield* statement(sql`DELETE FROM capture_job`);
    yield* statement(sql`DELETE FROM capture_value`);
    return;
  }
  yield* statement(sql`DELETE FROM capture_job WHERE owner<>${keep}`);
  yield* statement(sql`DELETE FROM capture_value WHERE owner<>${keep}`);
  yield* setValue(sql, current, null, shared ? null : keep);
});

const references = Effect.fn("Capture.references")(function* (sql: Database, owner: string) {
  const rows = yield* statement(
    sql<{
      ref: string;
    }>`SELECT ref FROM capture_file JOIN capture_job ON job=seq WHERE owner=${owner}`,
  );
  return new Set(Arr.map(rows, (row) => row.ref));
});

const rejected = Effect.fn("Capture.rejected")(function* (
  sql: Database,
  slot: string,
  write?: { value: string; previous: string },
) {
  const scope = yield* parseSlot(slot);
  if (!scope.rejected) return yield* invalidCapture();
  yield* guard(sql, scope.principalId);
  const before = yield* valueAt(sql, slot);
  if (write !== undefined) {
    if ((before ?? "[]") !== write.previous) return yield* invalidCapture();
    yield* setValue(sql, slot, scope.principalId, write.value);
  }
  return before;
});

const cleanup = Effect.fn("Capture.cleanup")(function* (
  sql: Database,
  atomic: Run,
  collect: Options["collect"],
  keep: string | null,
  shared: boolean,
) {
  yield* atomic(retire(sql, keep, shared));
  if (keep === null || shared) return;
  const refs = yield* atomic(references(sql, keep));
  yield* fromMobilePromise(() => collect(keep, refs));
});

export const openCapture = Effect.fn("Capture.open")(function* (sql: Database, options: Options) {
  const { valid, source, run, locks, collect } = options;
  const rows = captureRows({ sql, valid });
  const exclusive = captureLock(locks);
  const atomic = <A>(work: Effect.Effect<A, StorageError>) =>
    run(transaction(sql)(checkVersion(sql).pipe(Effect.andThen(work))));
  yield* exclusive(run(importCaptures(sql, source, rows.insert, rows.verify)));

  const access = <A>(owner: string, work: Effect.Effect<A, StorageError>) =>
    guard(sql, owner).pipe(Effect.andThen(work), atomic, runMobileEffect);
  const transition = <A>(work: () => Promise<A>) =>
    fromMobilePromise(work).pipe(exclusive, runMobileEffect);
  const binding: CaptureBinding = {
    transition,
    stamps: {
      getItem: (key) => valueAt(sql, key).pipe(atomic, runMobileEffect),
      setItem: (key, body) => setValue(sql, key, null, body).pipe(atomic, runMobileEffect),
      removeItem: (key) => setValue(sql, key, null, null).pipe(atomic, runMobileEffect),
    },
    retire: (keep, shared) => cleanup(sql, atomic, collect, keep, shared).pipe(runMobileEffect),
    storage: {
      lock: (_slot, work) => transition(work),
      rows: {
        list: (scope, key) => access(scope.principalId, rows.list(scope, key)),
        change: (scope, previous, next) =>
          access(scope.principalId, rows.change(scope, previous, next)),
      },
      load: (slot) => rejected(sql, slot).pipe(atomic, runMobileEffect),
      save: (slot, value, previous) =>
        rejected(sql, slot, { value, previous }).pipe(atomic, Effect.asVoid, runMobileEffect),
    },
  };
  yield* bindCapture(binding);
  return binding;
});
