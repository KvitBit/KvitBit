/**
 * Read-only export of the retired systemd poller's SQLite ledger, so the `kvitbit-alert-inbox`
 * T3 workflow can seed its store once instead of re-triaging alerts that already became issues.
 */

import { Database } from "bun:sqlite";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class LegacyExportError extends Schema.TaggedError<
  LegacyExportError,
  { readonly brand: unique symbol }
>()("LegacyExportError", {
  reason: Schema.String,
}) {}

export interface LegacyAlertKeys {
  readonly objectKeys: ReadonlyArray<string>;
  readonly deliveryHashes: ReadonlyArray<string>;
  readonly dedupKeys: ReadonlyArray<string>;
  readonly messageIds: ReadonlyArray<string>;
}

const LegacyRows = Schema.Array(
  Schema.Struct({
    object_key: Schema.String,
    delivery_hash: Schema.String,
    dedup_key: Schema.NullOr(Schema.String),
    message_id: Schema.NullOr(Schema.String),
    status: Schema.Literals(["created", "duplicate", "rejected"]),
  }),
);

// Only terminal rows: `claiming` and `retry` rows never produced a settled outcome.
const TERMINAL_ROWS_SQL = `
  SELECT object_key, delivery_hash, dedup_key, message_id, status
    FROM processed_alert
   WHERE status IN ('created', 'duplicate', 'rejected')
   ORDER BY object_key`;

const failed = (cause: unknown) =>
  LegacyExportError.make({
    reason: `Legacy SQLite export failed: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const nonEmpty = (values: ReadonlyArray<string | null>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.filter(values, (value): value is string => value !== null && value !== ""));

const readTerminalRows = (path: string) =>
  Effect.acquireUseRelease(
    Effect.try({ try: () => new Database(path, { readonly: true }), catch: failed }),
    (db) => Effect.try({ try: () => db.query(TERMINAL_ROWS_SQL).all(), catch: failed }),
    (db) => Effect.sync(() => db.close()),
  ).pipe(
    Effect.flatMap((rows) =>
      Schema.decodeUnknownEffect(LegacyRows)(rows).pipe(Effect.mapError(failed)),
    ),
  );

/**
 * Fails when `path` does not exist, so a wrong path cannot seed an empty ledger; never writes to
 * or creates the database. Every terminal row marks its object settled, but only `created` and
 * `duplicate` rows seed dedup keys: the poller never dedups against rejected (unverified) mail.
 */
export const exportLegacySqlite = Effect.fn("AlertInbox.exportLegacySqlite")(function* (
  path: string,
) {
  const exists = yield* Effect.tryPromise({ try: () => Bun.file(path).exists(), catch: failed });
  if (!exists) return yield* failed(`no ledger at ${path}`);
  const rows = yield* readTerminalRows(path);
  const accepted = Arr.filter(rows, (row) => row.status !== "rejected");
  return {
    objectKeys: nonEmpty(Arr.map(rows, (row) => row.object_key)),
    deliveryHashes: nonEmpty(Arr.map(accepted, (row) => row.delivery_hash)),
    dedupKeys: nonEmpty(Arr.map(accepted, (row) => row.dedup_key)),
    messageIds: nonEmpty(Arr.map(accepted, (row) => row.message_id)),
  } satisfies LegacyAlertKeys;
});
