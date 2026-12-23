import { type ReactNode, useMemo, useRef } from "react";
import type { ApiRunner } from "../../runtime/api-runtime";
import {
  EditorHandoffContext,
  type HandoffStore,
  type StagedDocumentEdit,
} from "./editor-handoff-context";

interface ScopedReviewHandoff {
  readonly scope: ApiRunner;
  readonly requestKey: string;
}

interface ScopedDocumentHandoff extends StagedDocumentEdit {
  readonly scope: ApiRunner;
}

export function EditorHandoffProvider({ children }: { readonly children: ReactNode }) {
  const reviewRef = useRef<ScopedReviewHandoff | null>(null);
  const stagedEditRef = useRef<ScopedDocumentHandoff | null>(null);

  const store = useMemo<HandoffStore>(
    () => ({
      requestReview: (scope, requestKey) => {
        reviewRef.current = { scope, requestKey };
      },
      consumeReview: (scope, requestKey) => {
        const current = reviewRef.current;
        if (current === null || current.scope !== scope || current.requestKey !== requestKey) {
          return false;
        }
        reviewRef.current = null;
        return true;
      },
      stageValidatedEdit: (scope, staged) => {
        stagedEditRef.current = { scope, ...staged };
      },
      consumeValidatedEdit: (scope, workspaceId, id) => {
        const current = stagedEditRef.current;
        if (
          current === null ||
          current.scope !== scope ||
          current.workspaceId !== workspaceId ||
          current.document.id !== id
        ) {
          return null;
        }
        stagedEditRef.current = null;
        return current.document;
      },
    }),
    [],
  );

  return <EditorHandoffContext.Provider value={store}>{children}</EditorHandoffContext.Provider>;
}
