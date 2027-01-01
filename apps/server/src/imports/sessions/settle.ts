/** Settles saves whose worker is gone from the proof they left (ADR 0019, rule I5). */
import type { CoreError } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { emitDiagnostic } from "../../logging/diagnostics";
import { decodeStored, StoredUuid } from "../../persistence/codec";
import type { DbRow } from "../../persistence/table";
import { expireAttempts } from "../reconciliation";
import { IDLE, patchOf } from "./issues";
import type { ItemRow, SessionRow } from "./model";
import { orUnavailable, type SessionStore } from "./store";

const CREATES: ReadonlyArray<string> = [
  "contact.save",
  "document.import",
  "document.issue",
  "expense.record",
  "payment.record",
];

const LiveRun = Schema.Struct({ lease: Schema.String, remaining: Schema.Finite });
const decodeLive = decodeStored(LiveRun);
const decodeUuid = decodeStored(StoredUuid);

export type Settlement =
  | { readonly _tag: "Settled" }
  /** Another run still holds the lease, so nothing is proved yet. */
  | {
      readonly _tag: "Busy";
      readonly lease: string;
      readonly remainingSeconds: number;
      readonly isSaving: boolean;
    };

const settleItem = Effect.fn("ImportSessions.settleItem")(function* (
  store: SessionStore,
  session: SessionRow,
  item: ItemRow,
) {
  const { sql } = store;
  const [effect] =
    item.identity === null || item.attempt === null
      ? []
      : yield* sql<DbRow>`select record_id from import_effects where workspace_id=${session.workspaceId}
 and identity=${item.identity} and attempt=${item.attempt}`.pipe(orUnavailable);
  const recordId = effect === undefined ? null : (effect["record_id"] ?? item.recordId);
  if (recordId === null) {
    // No row, or one without a record: nothing is on record for this item, so it runs again.
    return yield* store.patch(session.id, item.key, { ...IDLE, outcome: "pending" });
  }
  return yield* store.patch(
    session.id,
    item.key,
    patchOf({
      _tag: "Saved",
      outcome: Arr.contains(CREATES, item.operation ?? "") ? "added" : "matched",
      record: decodeUuid(recordId),
      alias: item.aliasId,
    }),
  );
});

/**
 * `expireAttempts` waits for a commit that already holds the attempt row and fences any later one,
 * so once no run is live an effects row, or its absence, is final.
 */
export const settleSession = Effect.fn("ImportSessions.settle")(function* (
  store: SessionStore,
  session: SessionRow,
): Effect.fn.Return<Settlement, CoreError> {
  const { sql } = store;
  yield* expireAttempts(sql, session.workspaceId).pipe(orUnavailable);
  const result = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* store.find(session.workspaceId, session.id, "lock");
        const items = yield* store.items(session.id);
        const saving = Arr.filter(
          Arr.fromIterable(items.values()),
          ({ outcome }) => outcome === "saving",
        );
        const [live] = yield* sql<DbRow>`select lease::text as lease,
 greatest(0,extract(epoch from lease-clock_timestamp()))::float8 as remaining
 from import_attempts where session_id=${session.id} and state='running'`;
        if (live !== undefined) {
          const { lease, remaining } = decodeLive({
            lease: live["lease"],
            remaining: Number(live["remaining"]),
          });
          return {
            _tag: "Busy" as const,
            lease,
            remainingSeconds: Math.ceil(remaining),
            isSaving: saving.length > 0,
          };
        }
        yield* Effect.forEach(saving, (item) => settleItem(store, session, item), {
          concurrency: 1,
          discard: true,
        });
        const closed = yield* sql<{
          readonly id: string;
          readonly request_id: string;
        }>`update import_attempts set state='stopped',generation=generation+1,updated_at=now()
 where session_id=${session.id} and state='unresolved' returning id,request_id`;
        return { _tag: "Settled" as const, closed };
      }),
    )
    .pipe(orUnavailable);
  if (result._tag === "Busy") return result;
  yield* Effect.forEach(
    result.closed,
    (row) =>
      emitDiagnostic({
        eventKind: "attempt_reconciled",
        eventId: `${row.id}:attempt_reconciled`,
        attemptId: row.id,
        requestId: row.request_id,
        operation: "imports.execute",
        parserVersion: "1",
        provider: session.provider,
        observationSource: "reconciliation",
        phase: "stopped",
      }).pipe(Effect.ignoreCause),
    { concurrency: 1, discard: true },
  );
  return { _tag: "Settled" };
});
