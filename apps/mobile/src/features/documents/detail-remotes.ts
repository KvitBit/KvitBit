import type { DocumentId, WorkspaceId } from "@kvitbit/domain/contract";
import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import { useCallback, useMemo } from "react";
import { useRemote } from "../../runtime/api-runtime";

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
  const docRemote = useRemote(
    useMemo(
      () =>
        documentId === null
          ? null
          : (api: KvitbitApiClient) =>
              api.documents.get({
                params: { workspaceId, documentId },
              }),
      [workspaceId, documentId],
    ),
  );

  const paymentsRemote = useRemote(
    useMemo(
      () =>
        documentId === null
          ? null
          : (api: KvitbitApiClient) =>
              api.payments.listForDocument({
                params: { workspaceId, documentId },
              }),
      [workspaceId, documentId],
    ),
  );

  const historyRemote = useRemote(
    useMemo(
      () =>
        documentId === null || tab !== "history"
          ? null
          : (api: KvitbitApiClient) =>
              api.documents.history({
                params: { workspaceId, documentId },
              }),
      [workspaceId, documentId, tab],
    ),
  );

  const shareViewsRemote = useRemote(
    useMemo(
      () =>
        documentId === null || tab !== "share"
          ? null
          : (api: KvitbitApiClient) =>
              api.shareLinks.views({
                params: { workspaceId, documentId },
                query: { limit: 50 },
              }),
      [workspaceId, documentId, tab],
    ),
  );

  const reloadAll = useCallback(() => {
    docRemote.reload();
    paymentsRemote.reload();
    if (tab === "history") historyRemote.reload();
    if (tab === "share") shareViewsRemote.reload();
  }, [docRemote, paymentsRemote, historyRemote, shareViewsRemote, tab]);

  return { docRemote, paymentsRemote, historyRemote, shareViewsRemote, reloadAll };
}

export type DetailRemotes = ReturnType<typeof useDetailRemotes>;
