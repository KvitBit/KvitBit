import type { WorkspaceId } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import type {
  Intent,
  IntentKind,
  LocalStoreShape,
  RecordRef,
  Written,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import { useCallback, useEffect, useEffectEvent } from "react";
import { useApi, useScopedStoreRemote } from "../../runtime/api-runtime";
import { runFeatureCallback } from "../ui-effect";
import type { UseAutosaveResult } from "./use-autosave";

export interface PendingRecord {
  readonly head: Intent;
  readonly latest: Intent;
}

// A chained edit is a full form. Show the newest input, but resolve the blocker first.
function pendingRecords({
  rows,
  collection,
}: {
  readonly rows: readonly Intent[];
  readonly collection: "expenses" | "priceListItems";
}) {
  const groups = new Map<string, PendingRecord>();
  for (const row of rows) {
    const matches =
      collection === "expenses"
        ? row.kind === "expenses.record" || row.kind === "expenses.edit"
        : row.kind === "priceList.create" || row.kind === "priceList.update";
    if (!matches) continue;
    groups.set(row.aggregate, { head: groups.get(row.aggregate)?.head ?? row, latest: row });
  }
  return Arr.fromIterable(groups.values());
}

export function usePendingRecords({
  workspaceId,
  collection,
}: {
  readonly workspaceId: WorkspaceId;
  readonly collection: "expenses" | "priceListItems";
}) {
  const api = useApi();
  const remote = useScopedStoreRemote({
    workspaceId,
    collections: [collection],
    call: useCallback(
      (store: LocalStoreShape) =>
        Effect.map(store.outbox({ _tag: "Workspace", workspaceId }), (rows) => ({
          api,
          workspaceId,
          records: pendingRecords({ rows, collection }),
        })),
      [api, workspaceId, collection],
    ),
  });
  const state = remote.state;
  if (state._tag !== "Ready" || state.value.workspaceId !== workspaceId || state.value.api !== api)
    return { ready: false, records: [] };
  return { ready: true, records: state.value.records };
}

// The editor retains a synchronously rejected draft. Leave conflicts and all
// asynchronous failures in the outbox for explicit resolution.
export const acceptEditorWrite =
  ({
    store,
    workspaceId,
  }: {
    readonly store: LocalStoreShape;
    readonly workspaceId: WorkspaceId;
  }) =>
  <K extends IntentKind>(written: Written<K>) => {
    if (written._tag === "Confirmed" || written._tag === "Queued") return Effect.succeed(written);
    if (written._tag === "Stale" || written.intent === null) return Effect.fail(written.error);
    return store
      .discard({ _tag: "Workspace", workspaceId }, written.intent.id)
      .pipe(Effect.andThen(Effect.fail(written.error)));
  };

// A queued write is durable, while PendingSync still has unsent input.
export const closeStatus = (status: UseAutosaveResult["state"]["status"]) =>
  status._tag === "WaitingToSync" && status.reason === "Queued" ? "Saved" : status._tag;

export interface EditorTarget {
  readonly resolvedCreateId?: string | undefined;
  readonly id: RecordRef<string>;
  readonly revision: number | null;
  readonly queuedIntentId?: string | undefined;
}

interface Confirmation {
  readonly id: string;
  readonly revision: number;
}

// A save can race the React subscription. Resolve the last submitted intent again
// at the write boundary. A missing row alone cannot distinguish replay from discard.
export const resolveEditorTarget = Effect.fn("Editor.resolveTarget")(function* (
  store: LocalStoreShape,
  workspaceId: WorkspaceId,
  target: EditorTarget,
) {
  const intentId = target.queuedIntentId;
  if (intentId === undefined) return target;
  const scope = { _tag: "Workspace", workspaceId } as const;
  const rows = yield* store.outbox(scope);
  const confirmed = yield* store.confirmation(scope, intentId);
  const resolvedCreateId = Predicate.isString(target.id) ? undefined : target.id.pendingIntentId;
  if (confirmed !== null) return { ...confirmed, resolvedCreateId };
  if (!Arr.some(rows, (row) => row.id === intentId)) return yield* Effect.fail(UiError.pendingSync);
  // A queued follower may already have been retargeted while its create drained.
  if (!Predicate.isString(target.id) && target.id.pendingIntentId !== intentId) {
    const created = yield* store.confirmation(scope, target.id.pendingIntentId);
    if (created !== null) return { ...created, resolvedCreateId };
  }
  return target;
});

export function usePendingCompletion({
  workspaceId,
  intentId,
  ready,
  records,
  autosave,
  accept,
}: {
  readonly workspaceId: WorkspaceId;
  readonly intentId: string | undefined;
  readonly ready: boolean;
  readonly records: readonly PendingRecord[];
  readonly autosave: UseAutosaveResult;
  readonly accept: (id: string, value: Confirmation) => void;
}) {
  const api = useApi();
  const publish = useEffectEvent((id: string, value: Confirmation) => {
    if (id !== intentId || autosave.state.status._tag === "Saving") return;
    accept(id, value);
    const status = autosave.state.status;
    if (status._tag === "WaitingToSync" && status.reason === "Queued") autosave.markReloaded();
  });
  useEffect(() => {
    if (
      !ready ||
      intentId === undefined ||
      Arr.some(records, ({ latest }) => latest.id === intentId)
    )
      return;
    return runFeatureCallback({
      effect: Effect.promise(() =>
        api.store((store) => store.confirmation({ _tag: "Workspace", workspaceId }, intentId)),
      ),
      onExit: (exit) => {
        if (Exit.isFailure(exit)) return;
        const result = exit.value;
        if (result._tag === "Ok" && result.value !== null) publish(intentId, result.value);
      },
    });
  }, [api, workspaceId, ready, records, intentId]);
}
