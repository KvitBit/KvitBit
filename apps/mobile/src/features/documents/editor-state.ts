import type { ContactId, DocumentId, DocumentView, FxRateView } from "@kvitbit/domain/contract";
import type { describeError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useReloadSignal } from "../../runtime/api-runtime";
import { runFeatureEffect } from "../ui-effect";
import type { WorkspaceDefaultsView } from "./codecs";
import {
  createEmptyLine,
  defaultTreatmentForRegime,
  draftForNew,
  draftFromDocument,
  type EditableDocumentKind,
  type EditorDraft,
  type EditorLineDraft,
} from "./editor-model";
import {
  type EditorReferences,
  editorReferencesReady,
  findEditorContact,
} from "./editor-references";
import type { useRequestOwner } from "./request-mutation";
import { openImportedDraft, type recordImportedDraftWrite } from "./template-import";

export type DocumentEditorProps =
  | {
      readonly mode: "new";
      readonly kind: EditableDocumentKind;
      readonly contactId?: ContactId;
      readonly duplicateId?: DocumentId;
    }
  | {
      readonly mode: "edit";
      readonly documentId: DocumentId;
    };

export type SetEditorDraft = Dispatch<SetStateAction<EditorDraft | null>>;

export interface EditorDraftFields {
  readonly draft: EditorDraft;
  readonly setDraft: SetEditorDraft;
  readonly isLocked: boolean;
}

export function useEditorDraft({
  references,
  requestOwner,
}: {
  readonly references: EditorReferences;
  readonly requestOwner: ReturnType<typeof useRequestOwner>;
}) {
  const { originalDoc, setCachedTemplate } = references;
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [templateLoadFailure, setTemplateLoadFailure] = useState<"storage" | "revision" | null>(
    null,
  );
  const [templateLoadSignal, reloadTemplate] = useReloadSignal();
  const importDocId = originalDoc?.id ?? null;
  const importRevision = originalDoc?.revision ?? null;

  useEffect(() => {
    if (
      draft !== null ||
      requestOwner === null ||
      importDocId === null ||
      importRevision === null ||
      templateLoadSignal.aborted
    )
      return;
    let live = true;
    runFeatureEffect(
      openImportedDraft(requestOwner, importDocId, importRevision).pipe(
        Effect.match({
          onSuccess: (seed) => {
            if (live && !templateLoadSignal.aborted) {
              setTemplateLoadFailure(null);
              setCachedTemplate({ revision: importRevision, seed });
            }
          },
          onFailure: (error) => {
            if (live && !templateLoadSignal.aborted)
              setTemplateLoadFailure(error._tag === "StaleImportedDraft" ? "revision" : "storage");
          },
        }),
      ),
    );
    return () => {
      live = false;
    };
  }, [draft, importDocId, importRevision, requestOwner, templateLoadSignal, setCachedTemplate]);

  return { draft, setDraft, templateLoadFailure, setTemplateLoadFailure, reloadTemplate };
}

export function useEditorControls() {
  const savedDraft = useRef<{
    readonly draft: EditorDraft;
    readonly id: DocumentId;
    readonly revision: number;
  } | null>(null);
  const savedDoc = useRef<DocumentView | null>(null);
  const reloadingFrom = useRef<DocumentView | null>(null);
  const submitting = useRef(false);
  const [cnbFx, setCnbFx] = useState<FxRateView | null>(null);
  const [fxLoading, setFxLoading] = useState(false);
  const [fxUnavailable, setFxUnavailable] = useState(false);
  const [contactPickerOpen, setContactPickerOpen] = useState(false);
  const [pricePickerLineKey, setPricePickerLineKey] = useState<string | null>(null);
  const [priceMismatchWarning, setPriceMismatchWarning] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<"save" | "issue" | null>(null);
  const [pendingCheckpoint, setPendingCheckpoint] = useState<Parameters<
    typeof recordImportedDraftWrite
  > | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [serverIssues, setServerIssues] = useState<ReturnType<typeof describeError>["issues"]>([]);
  const [validationShown, setValidationShown] = useState(false);

  return {
    savedDraft,
    savedDoc,
    reloadingFrom,
    submitting,
    cnbFx,
    setCnbFx,
    fxLoading,
    setFxLoading,
    fxUnavailable,
    setFxUnavailable,
    contactPickerOpen,
    setContactPickerOpen,
    pricePickerLineKey,
    setPricePickerLineKey,
    priceMismatchWarning,
    setPriceMismatchWarning,
    busyMode,
    setBusyMode,
    pendingCheckpoint,
    setPendingCheckpoint,
    bannerError,
    setBannerError,
    serverIssues,
    setServerIssues,
    validationShown,
    setValidationShown,
  };
}

export type EditorControls = ReturnType<typeof useEditorControls>;

export function useInitializeEditor({
  props,
  references,
  draft,
  setDraft,
  controls: { savedDraft, reloadingFrom, setContactPickerOpen },
}: {
  readonly props: DocumentEditorProps;
  readonly references: EditorReferences;
  readonly draft: EditorDraft | null;
  readonly setDraft: SetEditorDraft;
  readonly controls: EditorControls;
}) {
  const {
    workspaceDefaults,
    bankAccounts,
    seriesList,
    contacts,
    originalDoc,
    cachedTemplate,
    templateContactArchived,
    sourceDocRemote,
  } = references;
  const readyToInit = editorReferencesReady(references);
  const importedSeed = cachedTemplate?.seed;
  // Initialize editor state once all reference data has loaded.
  useEffect(() => {
    if (!readyToInit || draft !== null) return;
    const reloadingFromDoc = reloadingFrom.current;
    if (
      reloadingFromDoc !== null &&
      sourceDocRemote.state._tag === "Ready" &&
      sourceDocRemote.state.value === reloadingFromDoc
    ) {
      return;
    }
    reloadingFrom.current = null;
    if (originalDoc !== null) {
      const initial = draftFromDocument(originalDoc, {
        workspaceDefaults,
        bankAccounts,
        seriesList,
        importedSeed: importedSeed ?? null,
      });
      const loaded = templateContactArchived ? { ...initial, contactId: null } : initial;
      savedDraft.current = { draft: loaded, id: originalDoc.id, revision: originalDoc.revision };
      setDraft(loaded);
      if (templateContactArchived) setContactPickerOpen(true);
      return;
    }
    if (
      props.mode === "new" &&
      props.duplicateId !== undefined &&
      sourceDocRemote.state._tag === "Ready"
    ) {
      setDraft(
        draftFromDocument(sourceDocRemote.state.value, {
          workspaceDefaults,
          bankAccounts,
          seriesList,
          duplicate: true,
        }),
      );
      return;
    }
    if (props.mode === "new") {
      const preselected = findEditorContact({ contacts, id: props.contactId });
      setDraft(
        draftForNew({
          kind: props.kind,
          workspaceDefaults,
          contact: preselected,
          bankAccounts,
          seriesList,
        }),
      );
    }
  }, [
    readyToInit,
    draft,
    props,
    sourceDocRemote.state,
    workspaceDefaults,
    bankAccounts,
    seriesList,
    contacts,
    originalDoc,
    importedSeed,
    savedDraft,
    reloadingFrom,
    setContactPickerOpen,
    setDraft,
    templateContactArchived,
  ]);
}

export function useEditorLineActions({
  setDraft,
  taxRegime,
}: {
  readonly setDraft: SetEditorDraft;
  readonly taxRegime: WorkspaceDefaultsView["taxRegime"];
}) {
  const updateLine = useCallback(
    (lineKey: string, patch: Partial<EditorLineDraft>) => {
      setDraft((prev) =>
        prev === null
          ? prev
          : {
              ...prev,
              lines: Arr.map(prev.lines, (line) =>
                line.key === lineKey ? { ...line, ...patch } : line,
              ),
            },
      );
    },
    [setDraft],
  );

  const removeLine = useCallback(
    (lineKey: string) => {
      setDraft((prev) =>
        prev === null || prev.lines.length <= 1
          ? prev
          : { ...prev, lines: Arr.filter(prev.lines, (line) => line.key !== lineKey) },
      );
    },
    [setDraft],
  );

  const addLine = useCallback(() => {
    setDraft((prev) =>
      prev === null
        ? prev
        : {
            ...prev,
            lines: [...prev.lines, createEmptyLine(defaultTreatmentForRegime(taxRegime))],
          },
    );
  }, [setDraft, taxRegime]);

  return { updateLine, removeLine, addLine };
}

export type EditorLineActions = ReturnType<typeof useEditorLineActions>;
