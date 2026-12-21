import type { WorkspaceId } from "@kvitbit/domain/contract";
import { Remote } from "@kvitbit/ui-port/api";
import {
  type Intent,
  isSyncSurfaceIntent,
  type LocalChange,
  type LocalStoreService,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect } from "react";
import { useApi, useManualStoreRemote } from "../../runtime/api-runtime";

export interface SyncIntents {
  /** The single list of deferred and attention intents (ADR-0018 L3), oldest first. */
  readonly intents: ReadonlyArray<Intent>;
  readonly awaited: ReadonlySet<string>;
}

const EMPTY: SyncIntents = { intents: [], awaited: new Set() };

/** Reads both the workspace's and the account's outbox; the Sync screen owns this raw read. */
const readSyncIntents = (store: LocalStoreService, workspaceId: WorkspaceId) =>
  Effect.all(
    {
      workspace: store.outbox({ _tag: "Workspace", workspaceId }),
      account: store.outbox({ _tag: "Account" }),
      awaited: store.awaited,
    },
    { concurrency: 1 },
  ).pipe(
    Effect.map(
      ({ workspace, account, awaited }): SyncIntents => ({
        intents: Arr.filter([...workspace, ...account], (intent) =>
          isSyncSurfaceIntent(intent, awaited),
        ),
        awaited,
      }),
    ),
  );

const touches = (change: LocalChange, workspaceId: WorkspaceId): boolean =>
  change._tag === "Outbox" &&
  (change.scope._tag === "Account" || change.scope.workspaceId === workspaceId);

export function useSyncIntents(workspaceId: WorkspaceId): {
  readonly ready: boolean;
  readonly value: SyncIntents;
  readonly reload: () => void;
} {
  const { subscribe } = useApi();
  const read = useCallback(
    (store: LocalStoreService) => readSyncIntents(store, workspaceId),
    [workspaceId],
  );
  const { state, reload } = useManualStoreRemote(read);
  useEffect(
    () =>
      subscribe((change) => {
        if (touches(change, workspaceId)) reload();
      }),
    [subscribe, reload, workspaceId],
  );
  return {
    ready: state._tag === "Ready",
    value: Option.getOrElse(Remote.value(state), () => EMPTY),
    reload,
  };
}
