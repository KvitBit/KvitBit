import type { WorkspaceId } from "@kvitbit/domain/contract";
import type { Intent, IntentKind, LocalStoreShape, Written } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useCallback, useEffect, useRef } from "react";
import { useApi, useScopedStoreRemote } from "../../runtime/api-runtime";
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

// A create has no stable server id until replay. Never turn its old placeholder
// into a fresh create or replace a draft with unsaved edits after a reconnect.
export function usePendingCompletion({
  pending,
  ready,
  autosave,
  close,
}: {
  readonly pending: PendingRecord | undefined;
  readonly ready: boolean;
  readonly autosave: UseAutosaveResult;
  readonly close: () => void;
}) {
  const seen = useRef<boolean>(false);
  useEffect(() => {
    if (!ready) return;
    if (pending !== undefined) {
      seen.current = true;
      return;
    }
    if (!seen.current) return;
    seen.current = false;
    if (!autosave.needsLeaveGuard && autosave.state.status._tag !== "Dirty") close();
  }, [pending, ready, autosave, close]);
}
