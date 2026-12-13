import {
  Intent,
  type OutboxUpdate,
  RecordConfirmations,
  StorageAborted,
  type StorageScope,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { statement } from "./sqlite-store";

export const invalid = () => StorageAborted.make({ reason: "Unreadable SQLite outbox" });
const strict = { onExcessProperty: "error" } as const;
const codec = Schema.fromJsonString(Intent);
export const confirmationCodec = Schema.fromJsonString(RecordConfirmations);
const encodeConfirmations = Schema.encodeEffect(confirmationCodec, strict);
const decode = Schema.decodeUnknownEffect(codec, strict);
const encode = Schema.encodeEffect(codec, strict);

export const readRows = Effect.fn("SQLite.readRows")(function* (
  sql: SqlClient.SqlClient,
  lifetime: number,
  scope: StorageScope,
) {
  const stored = yield* statement(
    sql`SELECT id, seq, aggregate, body FROM local_intent WHERE lifetime=${lifetime} ORDER BY seq`,
  );
  const result: Intent[] = [];
  for (const row of stored) {
    const value = yield* decode(row["body"]).pipe(Effect.mapError(invalid));
    if (
      value.id !== row["id"] ||
      value.seq !== row["seq"] ||
      value.aggregate !== row["aggregate"] ||
      !Equal.equals(value.scope, scope)
    )
      return yield* invalid();
    result.push(value);
  }
  return result;
});

// A reducer may replace a head and reuse its sequence. Remove changed rows
// before inserting replacements so every intermediate key stays unique.
const diff = Effect.fn("SQLite.diff")(function* (
  sql: SqlClient.SqlClient,
  lifetime: number,
  scope: StorageScope,
  previous: readonly Intent[],
  next: readonly Intent[],
) {
  const unchanged = new Map(Arr.map(previous, (row) => [row.id, row]));
  const changed: Intent[] = [];
  let last = -1;
  for (const row of next) {
    if (row.seq <= last || !Equal.equals(row.scope, scope)) return yield* invalid();
    last = row.seq;
    if (Equal.equals(unchanged.get(row.id), row)) unchanged.delete(row.id);
    else changed.push(row);
  }
  for (const id of unchanged.keys())
    yield* statement(sql`DELETE FROM local_intent WHERE lifetime=${lifetime} AND id=${id}`);
  for (const row of changed) {
    const body = yield* encode(row).pipe(Effect.mapError(invalid));
    yield* statement(
      sql`INSERT INTO local_intent(lifetime,id,seq,aggregate,body) VALUES(${lifetime},${row.id},${row.seq},${row.aggregate},${body})`,
    );
  }
});

export const reduce = Effect.fn("SQLite.reduce")(function* <A>(
  sql: SqlClient.SqlClient,
  lifetime: number,
  scope: StorageScope,
  current: RecordConfirmations,
  f: OutboxUpdate<A>,
) {
  const rows = yield* readRows(sql, lifetime, scope);
  const [next, result, confirmed] = f(rows, current);
  yield* diff(sql, lifetime, scope, rows, next);
  if (confirmed !== undefined && !Equal.equals(confirmed, current)) {
    const body = yield* encodeConfirmations(confirmed).pipe(Effect.mapError(invalid));
    yield* statement(
      sql`UPDATE local_session SET confirmations=${body} WHERE lifetime=${lifetime}`,
    );
  }
  return result;
});
