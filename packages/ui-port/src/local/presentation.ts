/**
 * Pure sync presentation projections (ADR-0018 Decision 3): maps durable intents and the tab's
 * in-memory `awaited` lease to exact user-facing phases and identity-stable record overlays with
 * zero timers.
 */

import * as Arr from "effect/Array";
import * as Fn from "effect/Function";

import { OutboxReducer } from "./outbox";
import type { Intent } from "./schema";
import { INTENT_SPECS, recordIdOf } from "./specs";

/** User-facing phase of an undrained intent (`attention` always takes precedence over `awaited`). */
export type IntentPhase = "sending" | "deferred" | "attention";

/** Per-record sync decoration state for list/detail rows. */
export type RecordSyncState = "synced" | IntentPhase;

const intentPhaseImpl = (intent: Intent, awaited: ReadonlySet<string>): IntentPhase => {
  if (OutboxReducer.needsAttention(intent)) return "attention";
  return awaited.has(intent.id) ? "sending" : "deferred";
};

export const intentPhase: {
  (awaited: ReadonlySet<string>): (intent: Intent) => IntentPhase;
  (intent: Intent, awaited: ReadonlySet<string>): IntentPhase;
} = Fn.dual(2, intentPhaseImpl);

const isDeferredIntentImpl = (intent: Intent, awaited: ReadonlySet<string>): boolean =>
  INTENT_SPECS[intent.kind].surface !== "ack" && intentPhaseImpl(intent, awaited) === "deferred";

/** Whether `intent` contributes to `SyncStatus.deferred` (non-attention, non-`ack`, not awaited). */
export const isDeferredIntent: {
  (awaited: ReadonlySet<string>): (intent: Intent) => boolean;
  (intent: Intent, awaited: ReadonlySet<string>): boolean;
} = Fn.dual(2, isDeferredIntentImpl);

const isSyncSurfaceIntentImpl = (intent: Intent, awaited: ReadonlySet<string>): boolean => {
  const phase = intentPhaseImpl(intent, awaited);
  if (phase === "attention") return true;
  return INTENT_SPECS[intent.kind].surface !== "ack" && phase === "deferred";
};

/**
 * Whether `intent` appears in the dedicated Sync screen/panel: all `attention` intents (including
 * stuck `ack` intents) plus non-`ack` `deferred` intents.
 */
export const isSyncSurfaceIntent: {
  (awaited: ReadonlySet<string>): (intent: Intent) => boolean;
  (intent: Intent, awaited: ReadonlySet<string>): boolean;
} = Fn.dual(2, isSyncSurfaceIntentImpl);

const recordSyncStateImpl = (
  intents: ReadonlyArray<Intent>,
  awaited: ReadonlySet<string>,
): RecordSyncState => {
  if (intents.length === 0) return "synced";
  let deferred = false;
  for (const intent of intents) {
    const phase = intentPhaseImpl(intent, awaited);
    if (phase === "attention") return "attention";
    if (phase === "deferred") deferred = true;
  }
  return deferred ? "deferred" : "sending";
};

/** Highest-priority sync state across a record's pending intents (`attention > deferred > sending`). */
export const recordSyncState: {
  (awaited: ReadonlySet<string>): (intents: ReadonlyArray<Intent>) => RecordSyncState;
  (intents: ReadonlyArray<Intent>, awaited: ReadonlySet<string>): RecordSyncState;
} = Fn.dual(2, recordSyncStateImpl);

/** One identity-stable list entry merging a confirmed row and any pending intents for its UUIDv7 id. */
export interface OverlaidRecord<R> {
  readonly id: string;
  readonly record: R | null;
  readonly pending: ReadonlyArray<Intent>;
  readonly sync: RecordSyncState;
}

const groupPendingByRecord = (
  pending: ReadonlyArray<Intent>,
): ReadonlyMap<string, ReadonlyArray<Intent>> => {
  const grouped = new Map<string, Array<Intent>>();
  for (const intent of pending) {
    const key = recordIdOf(intent) ?? intent.id;
    const existing = grouped.get(key);
    if (existing === undefined) grouped.set(key, [intent]);
    else existing.push(intent);
  }
  return grouped;
};

/**
 * Identity-stable record overlay (ADR-0018 L2): pending edits decorate their existing confirmed
 * row in place without removing it from the list, while pending creates appear with their
 * permanent UUIDv7 id so keys never change upon confirmation.
 */
export const overlayRecords = <R extends { readonly id: string }>({
  records,
  pending,
  awaited,
}: {
  readonly records: ReadonlyArray<R>;
  readonly pending: ReadonlyArray<Intent>;
  readonly awaited: ReadonlySet<string>;
}): ReadonlyArray<OverlaidRecord<R>> => {
  const byId = groupPendingByRecord(pending);
  const matched = new Set<string>();
  const confirmed: ReadonlyArray<OverlaidRecord<R>> = Arr.map(records, (record) => {
    matched.add(record.id);
    const intents = byId.get(record.id) ?? [];
    return {
      id: record.id,
      record,
      pending: intents,
      sync: recordSyncStateImpl(intents, awaited),
    };
  });
  const pendingOnly: Array<OverlaidRecord<R>> = [];
  for (const [id, intents] of byId) {
    if (matched.has(id)) continue;
    pendingOnly.push({
      id,
      record: null,
      pending: intents,
      sync: recordSyncStateImpl(intents, awaited),
    });
  }
  return [...pendingOnly, ...confirmed];
};
