import {
  type ContactId,
  type DocumentId,
  type DocumentView,
  type FxRateView,
  IsoDate,
  type TemplateInput,
} from "@kvitbit/domain/contract";
import type { describeError } from "@kvitbit/ui-port/api";
import { parseIsoDate } from "@kvitbit/ui-port/format";
import { pendingDraftInput } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useReloadSignal } from "../../runtime/api-runtime";
import type { useRequestOwner } from "../shared/request-mutation";
import { runFeatureEffect } from "../shared/ui-effect";
import type { BankAccountOption, WorkspaceDefaultsView } from "./codecs";
import {
  createEmptyLine,
  defaultBankAccountId,
  defaultTreatmentForRegime,
  draftForNew,
  draftFromDocument,
  draftFromPendingInput,
  type EditableDocumentKind,
  type EditorDraft,
  type EditorLineDraft,
  matchingBankAccounts,
} from "./editor-model";
import {
  type EditorReferences,
  editorReferencesReady,
  findEditorContact,
} from "./editor-references";
import { openImportedDraft, type recordImportedDraftWrite } from "./template-import";

export type DocumentEditorProps =
  | {
      readonly mode: "new";
      readonly kind: EditableDocumentKind;
      readonly contactId?: ContactId;
      readonly duplicateId?: DocumentId;
      readonly pendingIntentId?: string;
      readonly prefill?: TemplateInput;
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
  if (props.pendingIntentId !== undefined) return null;
  const preselected = findEditorContact({ contacts: references.contacts, id: props.contactId });
  if (props.prefill !== undefined)
    return draftFromPendingInput(props.prefill, { ...references, contact: preselected });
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

export type NewDraftDefaultField =
  | "currency"
  | "dueOn"
  | "language"
  | "seriesId"
  | "bankAccountId"
  | "paymentMethod"
  | "note";

const NEW_DRAFT_DEFAULT_FIELDS: ReadonlyArray<NewDraftDefaultField> = [
  "currency",
  "dueOn",
  "language",
  "seriesId",
  "bankAccountId",
  "paymentMethod",
  "note",
];

function prefilledFields(props: DocumentEditorProps) {
  const fields = new Set<NewDraftDefaultField>();
  if (props.mode !== "new" || props.prefill === undefined) return fields;
  const input = props.prefill;
  for (const field of ["currency", "language", "paymentMethod", "note"] as const) {
    if (input[field] !== undefined) fields.add(field);
  }
  if (input.due !== undefined) fields.add("dueOn");
  if (input.series !== undefined) fields.add("seriesId");
  if (input.bankAccount !== undefined) fields.add("bankAccountId");
  return fields;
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
  const [draft, setRawDraft] = useState<EditorDraft | null>(() =>
    initialNewDraft(props, references),
  );
  const touchedFields = useRef<Set<NewDraftDefaultField>>(prefilledFields(props));
  const [userEditVersion, setUserEditVersion] = useState(0);
  const setDraft = useCallback<SetEditorDraft>((update) => {
    setRawDraft((prev) => {
      const next = Predicate.isFunction(update) ? update(prev) : update;
      recordNewDraftTouchedFields({ touched: touchedFields.current, prev, next });
      return next;
    });
    if (update !== null) setUserEditVersion((v) => v + 1);
  }, []);
  const [templateLoadFailure, setTemplateLoadFailure] = useState<"storage" | "revision" | null>(
    null,
  );
  const [templateLoadSignal, reloadTemplate] = useReloadSignal();
  const importDocId = originalDoc?.id ?? null;
  const importRevision = originalDoc?.revision ?? null;
  const { pendingDraftBaseline, pendingDraftMissing } = usePendingDraft(
    props,
    draft,
    references,
    setRawDraft,
  );
  useImportedDraft({
    draft,
    requestOwner,
    importDocId,
    importRevision,
    templateLoadSignal,
    setCachedTemplate,
    setTemplateLoadFailure,
  });

  return {
    draft,
    setDraft,
    setRawDraft,
    touchedFields,
    userEditVersion,
    templateLoadFailure,
    setTemplateLoadFailure,
    pendingDraftBaseline,
    pendingDraftMissing,
    reloadTemplate,
  };
}

function usePendingDraft(
  props: DocumentEditorProps,
  draft: EditorDraft | null,
  references: EditorReferences,
  setRawDraft: Dispatch<SetStateAction<EditorDraft | null>>,
) {
  const pendingIntentId = props.mode === "new" ? props.pendingIntentId : undefined;
  const pendingDraftBaseline = useRef<{ intentId: string; draft: EditorDraft } | null>(null);
  const [pendingDraftMissing, setPendingDraftMissing] = useState(false);

  useEffect(() => {
    if (pendingIntentId === undefined || draft !== null) return;
    const outbox = references.pendingOutboxRemote.state;
    if (outbox._tag === "Failed") {
      setPendingDraftMissing(true);
      return;
    }
    if (outbox._tag !== "Ready") return;
    const input = Option.getOrNull(pendingDraftInput(outbox.value, pendingIntentId));
    if (input === null) {
      setPendingDraftMissing(true);
      return;
    }
    const loaded = draftFromPendingInput(input, {
      workspaceDefaults: references.workspaceDefaults,
      contact: findEditorContact({ contacts: references.contacts, id: input.contact }),
      bankAccounts: references.bankAccounts,
      seriesList: references.seriesList,
    });
    pendingDraftBaseline.current = { intentId: pendingIntentId, draft: loaded };
    setPendingDraftMissing(false);
    setRawDraft(loaded);
  }, [draft, pendingIntentId, references, setRawDraft]);

  return { pendingDraftBaseline, pendingDraftMissing };
}

function useImportedDraft({
  draft,
  requestOwner,
  importDocId,
  importRevision,
  templateLoadSignal,
  setCachedTemplate,
  setTemplateLoadFailure,
}: {
  readonly draft: EditorDraft | null;
  readonly requestOwner: ReturnType<typeof useRequestOwner>;
  readonly importDocId: DocumentId | null;
  readonly importRevision: number | null;
  readonly templateLoadSignal: ReturnType<typeof useReloadSignal>[0];
  readonly setCachedTemplate: EditorReferences["setCachedTemplate"];
  readonly setTemplateLoadFailure: Dispatch<SetStateAction<"storage" | "revision" | null>>;
}) {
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
  }, [
    draft,
    importDocId,
    importRevision,
    requestOwner,
    templateLoadSignal,
    setCachedTemplate,
    setTemplateLoadFailure,
  ]);
}

export function recordNewDraftTouchedFields({
  touched,
  prev,
  next,
}: {
  readonly touched: Set<NewDraftDefaultField>;
  readonly prev: EditorDraft | null;
  readonly next: EditorDraft | null;
}): void {
  if (prev === null || next === null) return;
  if (prev.contactId !== next.contactId) {
    // applyContactDefaults overwrites these fields from the contact/workspace defaults.
    touched.delete("currency");
    touched.delete("bankAccountId");
    touched.delete("seriesId");
    if (parseIsoDate(next.issuedOn) !== undefined) touched.delete("dueOn");
    return;
  }
  for (const field of NEW_DRAFT_DEFAULT_FIELDS) {
    if (prev[field] === next[field]) continue;
    if (
      field === "bankAccountId" &&
      next.bankAccountId === null &&
      prev.currency !== next.currency
    ) {
      continue;
    }
    touched.add(field);
  }
}

export function useEditorControls() {
  const savedDraft = useRef<{
    readonly draft: EditorDraft;
    readonly id: DocumentId;
    readonly revision: number;
  } | null>(null);
  const savedDoc = useRef<DocumentView | null>(null);
  const [issueBase, setIssueBase] = useState<DocumentView | null>(null);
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
    issueBase,
    setIssueBase,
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
  touchedFields,
  controls: { savedDraft, setContactPickerOpen },
}: {
  readonly props: DocumentEditorProps;
  readonly references: EditorReferences;
  readonly draft: EditorDraft | null;
  readonly setDraft: SetEditorDraft;
  readonly touchedFields: { readonly current: ReadonlySet<NewDraftDefaultField> };
  readonly controls: EditorControls;
}): boolean {
  const readyToInit = editorReferencesReady(references);
  const isFreshNew =
    props.mode === "new" && props.duplicateId === undefined && props.pendingIntentId === undefined;
  const initialBaseline = useRef<EditorDraft | null>(isFreshNew ? draft : null);
  const newDefaultsApplied = useRef(isFreshNew && readyToInit);
  const [newDraftHydrated, setNewDraftHydrated] = useState(isFreshNew && readyToInit);
  useEffect(() => {
    if (!readyToInit) return;
    if (
      props.mode === "new" &&
      props.duplicateId === undefined &&
      props.pendingIntentId === undefined
    ) {
      if (newDefaultsApplied.current) return;
      newDefaultsApplied.current = true;
      hydrateNewDraftDefaults({
        props,
        references,
        baseline: initialBaseline.current,
        touchedFields: touchedFields.current,
        setDraft,
      });
      setNewDraftHydrated(true);
      return;
    }
    if (draft !== null) return;
    initializeExistingDraft({
      props,
      references,
      savedDraft,
      setDraft,
      setContactPickerOpen,
    });
  }, [
    readyToInit,
    draft,
    props,
    references,
    savedDraft,
    setDraft,
    touchedFields,
    setContactPickerOpen,
  ]);
  return !isFreshNew || newDraftHydrated;
}

function hydrateNewDraftDefaults({
  props,
  references,
  baseline,
  touchedFields,
  setDraft,
}: {
  readonly props: Extract<DocumentEditorProps, { readonly mode: "new" }>;
  readonly references: EditorReferences;
  readonly baseline: EditorDraft | null;
  readonly touchedFields: ReadonlySet<NewDraftDefaultField>;
  readonly setDraft: SetEditorDraft;
}) {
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
      touchedFields,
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
  touchedFields,
  fallbackContactId,
  today,
  references,
}: {
  readonly current: EditorDraft;
  readonly baseline: EditorDraft;
  readonly touchedFields: ReadonlySet<NewDraftDefaultField>;
  readonly fallbackContactId?: ContactId | undefined;
  readonly today?: IsoDate | undefined;
  readonly references: Pick<
    EditorReferences,
    "contacts" | "workspaceDefaults" | "bankAccounts" | "seriesList"
  >;
}): EditorDraft {
  const userPickedContact = current.contactId !== baseline.contactId;
  const activeContactId = userPickedContact
    ? current.contactId
    : (fallbackContactId ?? current.contactId);
  const validIssuedOn = parseIsoDate(current.issuedOn) !== undefined;
  const loaded = buildLoadedNewDraft({
    current,
    activeContactId,
    dateBase: validIssuedOn ? IsoDate.make(current.issuedOn) : today,
    references,
  });
  const keep = (field: NewDraftDefaultField) => touchedFields.has(field);
  const currency = keep("currency") ? current.currency : loaded.currency;
  return {
    ...current,
    contactId: activeContactId,
    currency,
    dueOn: keep("dueOn") || !validIssuedOn ? current.dueOn : loaded.dueOn,
    language: keep("language") ? current.language : loaded.language,
    seriesId: resolveMergedSeriesId(current.seriesId, loaded.seriesId, keep("seriesId")),
    bankAccountId: resolveMergedBankAccountId(
      references.bankAccounts,
      currency,
      current.bankAccountId,
      keep("bankAccountId"),
    ),
    paymentMethod: keep("paymentMethod") ? current.paymentMethod : loaded.paymentMethod,
    note: keep("note") ? current.note : loaded.note,
  };
}

function buildLoadedNewDraft({
  current,
  activeContactId,
  dateBase,
  references: { contacts, workspaceDefaults, bankAccounts, seriesList },
}: {
  readonly current: EditorDraft;
  readonly activeContactId: ContactId | null;
  readonly dateBase: IsoDate | undefined;
  readonly references: Pick<
    EditorReferences,
    "contacts" | "workspaceDefaults" | "bankAccounts" | "seriesList"
  >;
}): EditorDraft {
  const contact = findEditorContact({ contacts, id: activeContactId });
  if (dateBase !== undefined) {
    return draftForNew({
      kind: current.kind,
      workspaceDefaults,
      contact,
      bankAccounts,
      seriesList,
      today: dateBase,
    });
  }
  return draftForNew({
    kind: current.kind,
    workspaceDefaults,
    contact,
    bankAccounts,
    seriesList,
  });
}

function resolveMergedSeriesId(
  currentSeriesId: EditorDraft["seriesId"],
  loadedSeriesId: EditorDraft["seriesId"],
  touched: boolean,
): EditorDraft["seriesId"] {
  if (touched && currentSeriesId !== null) return currentSeriesId;
  return loadedSeriesId;
}

function resolveMergedBankAccountId(
  bankAccounts: ReadonlyArray<BankAccountOption>,
  currency: EditorDraft["currency"],
  currentBankAccountId: EditorDraft["bankAccountId"],
  touched: boolean,
): EditorDraft["bankAccountId"] {
  if (
    touched &&
    currentBankAccountId !== null &&
    Arr.some(matchingBankAccounts(bankAccounts, currency), (b) => b.id === currentBankAccountId)
  ) {
    return currentBankAccountId;
  }
  return defaultBankAccountId(bankAccounts, currency);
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
