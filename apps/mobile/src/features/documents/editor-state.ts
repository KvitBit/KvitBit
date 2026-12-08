import type { ContactId, DocumentId, FxRateView } from "@kvitbit/domain/contract";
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
  defaultBankAccountId,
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

function initialNewDraft(
  props: DocumentEditorProps,
  references: EditorReferences,
): EditorDraft | null {
  if (props.mode !== "new" || props.duplicateId !== undefined) return null;
  const preselected = findEditorContact({ contacts: references.contacts, id: props.contactId });
  const base = draftForNew({
    kind: props.kind,
    workspaceDefaults: references.workspaceDefaults,
    contact: preselected,
    bankAccounts: references.bankAccounts,
    seriesList: references.seriesList,
  });
  return preselected === null && props.contactId !== undefined
    ? { ...base, contactId: props.contactId }
    : base;
}

export function useEditorDraft({
  props,
  references,
  requestOwner,
}: {
  readonly props: DocumentEditorProps;
  readonly references: EditorReferences;
  readonly requestOwner: ReturnType<typeof useRequestOwner>;
}) {
  const { originalDoc, setCachedTemplate } = references;
  const [draft, setDraft] = useState<EditorDraft | null>(() => initialNewDraft(props, references));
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
  controls: { savedDraft, setContactPickerOpen },
}: {
  readonly props: DocumentEditorProps;
  readonly references: EditorReferences;
  readonly draft: EditorDraft | null;
  readonly setDraft: SetEditorDraft;
  readonly controls: EditorControls;
}) {
  const readyToInit = editorReferencesReady(references);
  const isFreshNew = props.mode === "new" && props.duplicateId === undefined;
  const initialBaseline = useRef<EditorDraft | null>(isFreshNew ? draft : null);
  const newDefaultsApplied = useRef(isFreshNew && readyToInit);
  useEffect(() => {
    if (!readyToInit) return;
    if (props.mode === "new" && props.duplicateId === undefined) {
      if (newDefaultsApplied.current) return;
      newDefaultsApplied.current = true;
      hydrateNewDraftDefaults(props, references, initialBaseline.current, setDraft);
      return;
    }
    if (draft !== null) return;
    initializeExistingDraft({ props, references, savedDraft, setDraft, setContactPickerOpen });
  }, [readyToInit, draft, props, references, savedDraft, setDraft, setContactPickerOpen]);
}

function hydrateNewDraftDefaults(
  props: Extract<DocumentEditorProps, { readonly mode: "new" }>,
  references: EditorReferences,
  baseline: EditorDraft | null,
  setDraft: SetEditorDraft,
) {
  setDraft((current) => {
    if (current === null || baseline === null) {
      const preselected = findEditorContact({ contacts: references.contacts, id: props.contactId });
      return draftForNew({
        kind: props.kind,
        workspaceDefaults: references.workspaceDefaults,
        contact: preselected,
        bankAccounts: references.bankAccounts,
        seriesList: references.seriesList,
      });
    }
    return mergeLoadedNewDraftDefaults({
      current,
      baseline,
      fallbackContactId: props.contactId,
      references,
    });
  });
}

function initializeExistingDraft({
  props,
  references,
  savedDraft,
  setDraft,
  setContactPickerOpen,
}: {
  readonly props: DocumentEditorProps;
  readonly references: EditorReferences;
  readonly savedDraft: EditorControls["savedDraft"];
  readonly setDraft: SetEditorDraft;
  readonly setContactPickerOpen: EditorControls["setContactPickerOpen"];
}) {
  const {
    originalDoc,
    workspaceDefaults,
    bankAccounts,
    seriesList,
    cachedTemplate,
    templateContactArchived,
    sourceDocRemote,
  } = references;
  if (originalDoc !== null) {
    const initial = draftFromDocument(originalDoc, {
      workspaceDefaults,
      bankAccounts,
      seriesList,
      importedSeed: cachedTemplate?.seed ?? null,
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
  }
}

export function mergeLoadedNewDraftDefaults({
  current,
  baseline,
  fallbackContactId,
  references: { contacts, workspaceDefaults, bankAccounts, seriesList },
}: {
  readonly current: EditorDraft;
  readonly baseline: EditorDraft;
  readonly fallbackContactId?: ContactId | undefined;
  readonly references: Pick<
    EditorReferences,
    "contacts" | "workspaceDefaults" | "bankAccounts" | "seriesList"
  >;
}): EditorDraft {
  const userPickedContact = current.contactId !== baseline.contactId;
  const activeContactId = userPickedContact
    ? current.contactId
    : (fallbackContactId ?? current.contactId);
  const activeContact = findEditorContact({ contacts, id: activeContactId });
  const loaded = draftForNew({
    kind: current.kind,
    workspaceDefaults,
    contact: activeContact,
    bankAccounts,
    seriesList,
  });
  // A user contact pick already applied that contact's scalar defaults; keep every scalar field
  // as the user left it and only fill bankAccountId / seriesId once their option lists arrive.
  if (userPickedContact) {
    return {
      ...current,
      bankAccountId:
        current.bankAccountId === null
          ? defaultBankAccountId(bankAccounts, current.currency)
          : current.bankAccountId,
      seriesId: current.seriesId === null ? loaded.seriesId : current.seriesId,
    };
  }
  const currency = current.currency === baseline.currency ? loaded.currency : current.currency;
  const bankAccountId =
    current.bankAccountId === baseline.bankAccountId
      ? defaultBankAccountId(bankAccounts, currency)
      : current.bankAccountId;
  const seriesId = current.seriesId === baseline.seriesId ? loaded.seriesId : current.seriesId;
  return {
    ...current,
    contactId: activeContactId,
    currency,
    dueOn: current.dueOn === baseline.dueOn ? loaded.dueOn : current.dueOn,
    language: current.language === baseline.language ? loaded.language : current.language,
    seriesId,
    bankAccountId,
    paymentMethod:
      current.paymentMethod === baseline.paymentMethod
        ? loaded.paymentMethod
        : current.paymentMethod,
    note: current.note === baseline.note ? loaded.note : current.note,
  };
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
