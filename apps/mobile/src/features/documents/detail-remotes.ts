import type { DocumentId, WorkspaceId } from "@kvitbit/domain/contract";
import {
  CachedCollection,
  type LocalStoreService,
  type OnlineClient,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { useCallback, useMemo } from "react";
import { useRemote, useScopedStoreRemote } from "../../runtime/api-runtime";

export type DetailTab = "preview" | "payments" | "share" | "history";

export function useDetailRemotes({
  workspaceId,
  documentId,
  tab,
}: {
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId | null;
  readonly tab: DetailTab;
}) {
  const docRemote = useScopedStoreRemote({
    call: useMemo(
      () =>
        documentId === null
          ? null
          : (store: LocalStoreService) =>
              store
                .get({ collection: "documents", workspaceId, id: documentId })
                .pipe(Effect.map((got) => got.value)),
      [workspaceId, documentId],
    ),
    workspaceId,
    collections: ["documents"],
  });

  const paymentsRemote = useRemote({
    call: useMemo(
      () =>
        documentId === null
          ? null
          : (api: OnlineClient) =>
              api.payments.listForDocument({
                params: { workspaceId, documentId },
              }),
      [workspaceId, documentId],
    ),
    workspaceId,
    collections: CachedCollection.literals,
  });

  const historyRemote = useRemote({
    call: useMemo(
      () =>
        documentId === null || tab !== "history"
          ? null
          : (api: OnlineClient) =>
              api.documents.history({
                params: { workspaceId, documentId },
              }),
      [workspaceId, documentId, tab],
    ),
    workspaceId,
    collections: CachedCollection.literals,
  });

  const shareViewsRemote = useRemote({
    call: useMemo(
      () =>
        documentId === null || tab !== "share"
          ? null
          : (api: OnlineClient) =>
              api.shareLinks.views({
                params: { workspaceId, documentId },
                query: { limit: 50 },
              }),
      [workspaceId, documentId, tab],
    ),
    workspaceId,
    collections: CachedCollection.literals,
  });

  const reloadAll = useCallback(() => {
    docRemote.reload();
    paymentsRemote.reload();
    if (tab === "history") historyRemote.reload();
    if (tab === "share") shareViewsRemote.reload();
  }, [docRemote, paymentsRemote, historyRemote, shareViewsRemote, tab]);

  return { docRemote, paymentsRemote, historyRemote, shareViewsRemote, reloadAll };
}

export type DetailRemotes = ReturnType<typeof useDetailRemotes>;
