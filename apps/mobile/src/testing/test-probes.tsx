import type { WorkspaceId } from "@kvitbit/domain/contract";
import { Remote, type UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect } from "react";
import { usePagedFeed } from "../features/shared/paged-feed";
import {
  type ApiRunner,
  type StoreCall,
  type StoreRemoteHandle,
  useApi,
  useScopedStoreRemote,
} from "../runtime/api-runtime";

export function TemplatesProbe(props: {
  readonly workspaceId: WorkspaceId;
  readonly onReady: (api: ApiRunner, count: number) => void;
}) {
  const api = useApi();
  const list = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store.lookup({ kind: "templates", workspaceId: props.workspaceId }),
      [props.workspaceId],
    ),
    workspaceId: props.workspaceId,
    collections: [],
  });
  if (list.state._tag === "Ready") props.onReady(api, list.state.value.length);
  return <span>{list.state._tag}</span>;
}

export function FeedProbe({ load }: { readonly load: () => Effect.Effect<string, UiError> }) {
  const { state, reload } = usePagedFeed({ load });
  return (
    <button type="button" onClick={reload}>
      {Option.getOrElse(Remote.value(state), () => "")}
      {state._tag === "Failed" ? ` (${state.error._tag})` : ""}
    </button>
  );
}

export function ScopedStoreProbe<A>({
  workspaceId,
  call,
  sink,
}: {
  readonly workspaceId: WorkspaceId;
  readonly call: StoreCall<A, never> | null;
  readonly sink: (handle: StoreRemoteHandle<A, never>) => void;
}) {
  const handle = useScopedStoreRemote({
    call,
    workspaceId,
    collections: ["bankMovements"],
  });
  useEffect(() => {
    sink(handle);
  }, [handle, sink]);
  return null;
}
