/**
 * Context and hook for one-shot cross-route editor handoffs (review focus from
 * `EditReminders` and validated replacement documents across create->edit navigation).
 * Replaces module-global `WeakMap<ApiRunner, ...>` side-channels (L-26).
 */
import type { DocumentView, WorkspaceId } from "@kvitbit/domain/contract";
import { createContext, useContext, useMemo } from "react";
import { type ApiRunner, useApi } from "../../runtime/api-runtime";

export interface StagedDocumentEdit {
  readonly workspaceId: WorkspaceId;
  readonly document: DocumentView;
}

export interface HandoffStore {
  readonly requestReview: (scope: ApiRunner, requestKey: string) => void;
  readonly consumeReview: (scope: ApiRunner, requestKey: string) => boolean;
  readonly stageValidatedEdit: (scope: ApiRunner, staged: StagedDocumentEdit) => void;
  readonly consumeValidatedEdit: (
    scope: ApiRunner,
    workspaceId: WorkspaceId,
    id: string,
  ) => DocumentView | null;
}

const noopStore: HandoffStore = {
  requestReview: () => undefined,
  consumeReview: () => false,
  stageValidatedEdit: () => undefined,
  consumeValidatedEdit: () => null,
};

export const EditorHandoffContext = createContext<HandoffStore>(noopStore);

export interface ScopedEditorHandoff {
  readonly requestReview: (requestKey: string) => void;
  readonly consumeReview: (requestKey: string) => boolean;
  readonly stageValidatedEdit: (staged: StagedDocumentEdit) => void;
  readonly consumeValidatedEdit: (workspaceId: WorkspaceId, id: string) => DocumentView | null;
}

export function useEditorHandoff(): ScopedEditorHandoff {
  const api = useApi();
  const store = useContext(EditorHandoffContext);
  return useMemo(
    () => ({
      requestReview: (requestKey) => store.requestReview(api, requestKey),
      consumeReview: (requestKey) => store.consumeReview(api, requestKey),
      stageValidatedEdit: (staged) => store.stageValidatedEdit(api, staged),
      consumeValidatedEdit: (workspaceId, id) => store.consumeValidatedEdit(api, workspaceId, id),
    }),
    [api, store],
  );
}
