/**
 * Settings saves send a whole section. A save made while an edit of the same kind is queued
 * chains on that intent, so it would revert the queued change without a 412. The save reads the
 * outbox first and is refused while such an edit waits.
 */

import { type IntentKind, LocalStore, type OutboxScope } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import type { PageServices } from "../../app/api";
import { type PendingEdit, pendingEdits } from "../../app/pending";

export interface GuardedSave<M> {
  readonly scope: OutboxScope;
  readonly kind: IntentKind;
  /** The page's last outbox read; it decides when the fresh read fails. */
  readonly known: ReadonlyArray<PendingEdit>;
  /** Receives the whole fresh outbox read so the page can refresh its pending list. */
  readonly blocked: (pending: ReadonlyArray<PendingEdit>) => M;
  readonly save: Effect.Effect<M, never, PageServices>;
}

const hasKind = (pending: ReadonlyArray<PendingEdit>, kind: IntentKind): boolean =>
  Arr.some(pending, (edit) => edit.kind === kind);

export type BlockedNotice = "pending.saveBlocked" | "pending.saveBlockedAttention";

/**
 * The notice for a save of `kind`, or `undefined` when no such edit waits. An edit in an
 * attention state (Stale, Blocked, ...) never syncs by itself, so it gets its own notice.
 */
export const blockedNotice: {
  (kind: IntentKind): (pending: ReadonlyArray<PendingEdit>) => BlockedNotice | undefined;
  (pending: ReadonlyArray<PendingEdit>, kind: IntentKind): BlockedNotice | undefined;
} = Fn.dual(2, (pending: ReadonlyArray<PendingEdit>, kind: IntentKind) => {
  const same = Arr.filter(pending, (edit) => edit.kind === kind);
  if (same.length === 0) return;
  return Arr.some(same, (edit) => edit.attention)
    ? "pending.saveBlockedAttention"
    : "pending.saveBlocked";
});

/** Runs `save` only when the outbox holds no edit of the same kind. */
export const saveUnlessPending = <M>(
  guard: GuardedSave<M>,
): Effect.Effect<M, never, PageServices> =>
  Effect.flatMap(LocalStore, (store) => store.outbox(guard.scope)).pipe(
    Effect.map(pendingEdits),
    Effect.orElseSucceed(() => guard.known),
    Effect.flatMap((pending) =>
      hasKind(pending, guard.kind) ? Effect.succeed(guard.blocked(pending)) : guard.save,
    ),
  );
