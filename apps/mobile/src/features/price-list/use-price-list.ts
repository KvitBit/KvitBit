import { PriceListItemId, type WorkspaceSummary } from "@kvitbit/domain/contract";
import {
  describeError,
  type FieldIssue,
  inWorkspace,
  optimisticList,
  UiError,
} from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { type useApi, useStoreRemote } from "../../runtime/api-runtime";
import {
  acquireRequestKey,
  completeRequestKey,
  isRequestIntentExpired,
  requestIntentFailure,
  requestIntentReconciliationCopy,
  settlesRequestIntent,
} from "../../runtime/request-intent";
import { useOverlay } from "../../ui";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  type WriteAdapter,
} from "../shared/use-autosave";
import { useConflictReload } from "../shared/use-conflict-reload";
import {
  acceptEditorWrite,
  closeStatus,
  resolveEditorTarget,
  usePendingCompletion,
  usePendingRecords,
} from "../shared/use-pending-records";
import { runFeatureEffect } from "../ui-effect";
import {
  buildPriceListInput,
  emptyPriceListForm,
  type PriceListFormErrorCode,
  type PriceListFormState,
  type PriceListItemRecord,
  parsePriceListItem,
  parsePriceListItems,
  priceListFormFromItem,
  reloadPriceListItem,
  validatePriceListForm,
} from "./model";

const listOps = optimisticList<PriceListItemRecord>((item) => item.id);

export function usePriceList({
  api,
  workspaceId,
  owner,
  writable,
  searchText,
  includeArchived,
}: Pick<PriceListMutationContext, "api" | "workspaceId"> & {
  readonly owner: string | null;
  readonly writable: boolean;
  readonly searchText: string;
  readonly includeArchived: boolean;
}) {
  const { records: pending, ready } = usePendingRecords({
    workspaceId,
    collection: "priceListItems",
  });
  const rows = usePriceListRows(workspaceId, searchText, includeArchived);
  const draft = usePriceListDraft();
  const autosave = usePriceListAutosave({ api, workspaceId, writable, rows, draft });
  const handleSave = useSavePriceListItem({ api, workspaceId, writable, owner, rows, draft });
  const handleArchive = useArchivePriceListItem({ api, workspaceId, includeArchived, rows, draft });

  const dirtyRef = useRef(false);
  const { closeEditor, clearPendingClose } = usePriceListClose(draft, autosave, dirtyRef);

  const handleChangeForm = useCallback(
    (updater: (prev: PriceListFormState) => PriceListFormState, input: AutosaveInput = "text") => {
      const next = draft.updateForm(updater);
      if (next !== null && next.editingId !== null) {
        dirtyRef.current = true;
        autosave.markDirty(input);
      }
    },
    [autosave, draft],
  );

  const openForm = useCallback(
    (form: PriceListFormState) => {
      clearPendingClose();
      dirtyRef.current = false;
      draft.openForm(form);
      autosave.markReloaded();
    },
    [autosave, clearPendingClose, draft],
  );

  const openEdit = (item: PriceListItemRecord) => {
    if (!item.archived) openForm(priceListFormFromItem(item));
  };
  usePendingCompletion({
    workspaceId,
    intentId: draft.form?.queuedIntentId,
    ready,
    records: pending,
    autosave,
    accept: (id, value) => {
      const current = draft.formRef.current;
      if (current?.queuedIntentId !== id) return;
      const decoded = Schema.decodeOption(PriceListItemId)(value.id);
      if (Option.isNone(decoded)) return;
      updateDraftTarget(
        draft,
        current.editingId,
        {
          editingId: decoded.value,
          editingRevision: value.revision,
          queuedIntentId: undefined,
        },
        true,
      );
    },
  });
  const handleReload = useReloadPriceListItem({ workspaceId, draft, rows, openEdit });

  return {
    itemsRemote: rows.itemsRemote,
    pending,
    openForm,
    visibleItems: Arr.filter(
      rows.optimistic.value,
      (item) =>
        !Arr.some(
          pending,
          ({ head }) => head.target?._tag === "Server" && head.target.id === item.id,
        ),
    ),
    draft: { ...draft, handleChangeForm, openEdit, closeEditor },
    autosave,
    handleSave,
    handleArchive,
    handleReload,
  };
}

function usePriceListRows(
  workspaceId: WorkspaceSummary["id"],
  searchText: string,
  includeArchived: boolean,
) {
  const itemsRemote = useStoreRemote(
    useCallback(
      (store: LocalStoreService) =>
        Effect.map(
          store.list({
            collection: "priceListItems",
            workspaceId,
            query: {
              text: Str.trim(searchText) || undefined,
              includeArchived,
            },
          }),
          (listed) => parsePriceListItems(listed.value),
        ),
      [workspaceId, searchText, includeArchived],
    ),
  );

  const [optimistic, setOptimistic] = useState(() => listOps.init([]));
  const optimisticRef = useRef(optimistic);
  optimisticRef.current = optimistic;

  useEffect(() => {
    if (itemsRemote.state._tag === "Ready") {
      const next = listOps.rebase(optimisticRef.current, itemsRemote.state.value);
      setOptimistic(next);
      optimisticRef.current = next;
    }
  }, [itemsRemote.state]);

  return { itemsRemote, optimistic, optimisticRef, setOptimistic };
}

function usePriceListDraft() {
  const [form, setForm] = useState<PriceListFormState | null>(null);
  const formRef = useRef<PriceListFormState | null>(null);
  formRef.current = form;
  const [clientErrors, setClientErrors] = useState<
    Readonly<Partial<Record<string, PriceListFormErrorCode>>>
  >({});
  const [serverIssues, setServerIssues] = useState<ReadonlyArray<FieldIssue>>([]);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [staleRevision, setStaleRevision] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const savingRef = useRef<boolean>(false);

  const openCreate = useCallback(() => {
    if (savingRef.current) return;
    const next = emptyPriceListForm();
    formRef.current = next;
    setForm(next);
    setClientErrors({});
    setServerIssues([]);
    setBannerError(null);
    setStaleRevision(false);
  }, []);

  const openForm = useCallback((next: PriceListFormState) => {
    if (savingRef.current) return;
    formRef.current = next;
    setForm(next);
    setClientErrors({});
    setServerIssues([]);
    setBannerError(null);
    setStaleRevision(false);
  }, []);

  const closeEditor = useCallback(() => {
    if (savingRef.current) return;
    formRef.current = null;
    setForm(null);
    setClientErrors({});
    setServerIssues([]);
    setBannerError(null);
    setStaleRevision(false);
  }, []);

  const updateForm = useCallback((updater: (prev: PriceListFormState) => PriceListFormState) => {
    if (savingRef.current) return null;
    const current = formRef.current;
    if (current === null) return null;
    const next = updater(current);
    formRef.current = next;
    setForm(next);
    setClientErrors(next.editingId !== null ? validatePriceListForm(next) : {});
    setServerIssues([]);
    return next;
  }, []);

  return {
    form,
    formRef,
    setForm,
    clientErrors,
    setClientErrors,
    serverIssues,
    setServerIssues,
    bannerError,
    setBannerError,
    staleRevision,
    setStaleRevision,
    saving,
    setSaving,
    savingRef,
    openCreate,
    openForm,
    closeEditor,
    updateForm,
  };
}

interface PriceListMutationContext {
  readonly api: ReturnType<typeof useApi>;
  readonly workspaceId: WorkspaceSummary["id"];
  readonly rows: ReturnType<typeof usePriceListRows>;
  readonly draft: ReturnType<typeof usePriceListDraft>;
}

const updatePriceListItem = (
  store: LocalStoreService,
  workspaceId: WorkspaceSummary["id"],
  form: PriceListFormState,
  id: NonNullable<PriceListFormState["editingId"]>,
) =>
  resolveEditorTarget(store, workspaceId, {
    id,
    revision: form.editingRevision,
    queuedIntentId: form.queuedIntentId,
  }).pipe(
    Effect.flatMap((target) =>
      store.write("priceList.update", {
        workspaceId,
        itemId: target.id,
        expectedRevision: target.revision,
        resolvedCreateId: target.resolvedCreateId,
        afterIntentId: form.queuedIntentId,
        payload: buildPriceListInput(form),
      }),
    ),
    Effect.flatMap(acceptEditorWrite({ store, workspaceId })),
  );

const persistPriceListItem = Effect.fn("PriceList.persist")(function* ({
  api,
  workspaceId,
  owner,
  form,
  payload,
  onIntentCleanupError,
}: Pick<PriceListMutationContext, "api" | "workspaceId"> & {
  readonly owner: string | null;
  readonly form: PriceListFormState;
  readonly payload: ReturnType<typeof buildPriceListInput>;
  readonly onIntentCleanupError: () => void;
}) {
  const editingId = form.editingId;
  if (editingId !== null) {
    return yield* Effect.promise(() =>
      api.store((store) => updatePriceListItem(store, workspaceId, form, editingId)),
    );
  }
  if (owner === null) return null;
  const operation = "priceList.create";
  const key = yield* Effect.promise(() => acquireRequestKey(owner, operation, payload));
  const created = yield* Effect.promise(() =>
    api.store((store) =>
      store
        .write("priceList.create", { workspaceId, requestKey: key, payload })
        .pipe(Effect.flatMap(acceptEditorWrite({ store, workspaceId }))),
    ),
  );
  if (settlesRequestIntent(created)) {
    yield* Effect.promise(() => completeRequestKey(owner, operation, key)).pipe(
      Effect.catchCause(() => Effect.sync(() => onIntentCleanupError())),
    );
  }
  return created;
});

function useSavePriceListItem({
  api,
  workspaceId,
  owner,
  writable,
  rows,
  draft,
}: PriceListMutationContext & { readonly owner: string | null; readonly writable: boolean }) {
  const overlay = useOverlay();
  const { t, text, local } = useI18n();
  const { itemsRemote, optimisticRef, setOptimistic } = rows;
  const {
    form,
    staleRevision,
    savingRef,
    closeEditor,
    setClientErrors,
    setSaving,
    setBannerError,
    setServerIssues,
    setStaleRevision,
  } = draft;
  const handleSave = useCallback(
    () =>
      runFeatureEffect(
        Effect.gen(function* () {
          const submitted = checkedPriceListDraft(
            form,
            writable,
            staleRevision,
            savingRef.current,
            setClientErrors,
          );
          if (submitted === null) return;
          savingRef.current = true;
          setSaving(true);
          setBannerError(null);
          setServerIssues([]);
          setStaleRevision(false);

          const payload = buildPriceListInput(submitted);
          const editingExisting = submitted.editingId !== null;
          const result = yield* savePriceListWithCleanup(
            {
              api,
              workspaceId,
              owner,
              form: submitted,
              payload,
              onIntentCleanupError: () => overlay.toast(t("error.unknown")),
            },
            { savingRef, setSaving, setBannerError },
            { local, t },
          );
          if (result === null) return;

          if (result._tag === "Err") {
            showPriceListSaveError(
              result.error,
              { setBannerError, setServerIssues, setStaleRevision },
              text,
            );
            return;
          }
          const written = result.value;
          if (written._tag === "Queued") {
            overlay.toast(t("common.state.waitingToSync"));
            closeEditor();
            itemsRemote.reload();
            return;
          }
          finishPriceListSave(
            written.value,
            editingExisting,
            { itemsRemote, optimisticRef, setOptimistic },
            closeEditor,
            () => overlay.toast(t("common.toast.saved")),
          );
        }),
      ),
    [
      api,
      closeEditor,
      form,
      itemsRemote,
      optimisticRef,
      setOptimistic,
      savingRef,
      setBannerError,
      setClientErrors,
      setSaving,
      setServerIssues,
      setStaleRevision,
      local,
      overlay,
      owner,
      staleRevision,
      t,
      text,
      workspaceId,
      writable,
    ],
  );

  return handleSave;
}

function showPriceListSaveError(
  error: Parameters<typeof describeError>[0],
  {
    setStaleRevision,
    setServerIssues,
    setBannerError,
  }: Pick<
    PriceListMutationContext["draft"],
    "setStaleRevision" | "setServerIssues" | "setBannerError"
  >,
  text: ReturnType<typeof useI18n>["text"],
): void {
  const view = describeError(error);
  if (view.staleRevision) {
    setStaleRevision(true);
    return;
  }
  if (view.issues.length > 0) {
    setServerIssues(view.issues);
    return;
  }
  setBannerError(text(view.text));
}

function finishPriceListSave(
  value: Parameters<typeof parsePriceListItem>[0],
  editingExisting: boolean,
  {
    itemsRemote,
    optimisticRef,
    setOptimistic,
  }: Pick<PriceListMutationContext["rows"], "itemsRemote" | "optimisticRef" | "setOptimistic">,
  closeEditor: () => void,
  notifySaved: () => void,
): void {
  const saved = parsePriceListItem(value);
  notifySaved();
  closeEditor();
  if (saved !== null && editingExisting) {
    const next = listOps.rebase(
      optimisticRef.current,
      Arr.map(optimisticRef.current.base, (i) => (i.id === saved.id ? saved : i)),
    );
    setOptimistic(next);
    optimisticRef.current = next;
  }
  itemsRemote.reload();
}

const saveFailureMessage = (
  cause: Cause.Cause<never>,
  local: ReturnType<typeof useI18n>["local"],
  t: ReturnType<typeof useI18n>["t"],
): string =>
  cause.pipe(Cause.squash, requestIntentFailure, isRequestIntentExpired)
    ? local(requestIntentReconciliationCopy)
    : t("error.unknown");

function checkedPriceListDraft(
  form: PriceListFormState | null,
  writable: boolean,
  staleRevision: boolean,
  saving: boolean,
  setClientErrors: PriceListMutationContext["draft"]["setClientErrors"],
): PriceListFormState | null {
  if (!writable || form === null || staleRevision || saving) return null;
  const validation = validatePriceListForm(form);
  if (Rec.keys(validation).length === 0) return form;
  setClientErrors(validation);
  return null;
}

const savePriceListWithCleanup = (
  request: Parameters<typeof persistPriceListItem>[0],
  {
    savingRef,
    setSaving,
    setBannerError,
  }: Pick<PriceListMutationContext["draft"], "savingRef" | "setSaving" | "setBannerError">,
  { local, t }: Pick<ReturnType<typeof useI18n>, "local" | "t">,
) =>
  persistPriceListItem(request).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        setBannerError(saveFailureMessage(cause, local, t));
        return null;
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        savingRef.current = false;
        setSaving(false);
      }),
    ),
  );

const archiveListOperation = (item: PriceListItemRecord, includeArchived: boolean) =>
  includeArchived
    ? ({ _tag: "Replace", item: { ...item, archived: true } } as const)
    : ({ _tag: "Remove", id: item.id } as const);

function closeArchivedItemEditor(
  editingId: PriceListFormState["editingId"] | undefined,
  archivedId: PriceListItemRecord["id"],
  closeEditor: () => void,
): void {
  if (editingId === archivedId) closeEditor();
}

function useArchivePriceListItem({
  api,
  workspaceId,
  includeArchived,
  rows,
  draft,
}: PriceListMutationContext & { readonly includeArchived: boolean }) {
  const overlay = useOverlay();
  const { t, text, local } = useI18n();
  const { optimisticRef, setOptimistic } = rows;
  const { form, closeEditor } = draft;
  const handleArchive = useCallback(
    (item: PriceListItemRecord) =>
      runFeatureEffect(
        Effect.gen(function* () {
          const confirmed = yield* Effect.promise(() =>
            overlay.confirm({
              title: `${t("common.action.archive")} ${item.name}?`,
              body: local({
                cs: "Položka se skryje z výběru v editoru dokladů.",
                en: "The item will be hidden from document line pickers.",
                pl: "Pozycja zniknie z listy wyboru w edytorze dokumentów.",
                sk: "Položka sa skryje z výberu v editore dokladov.",
                uk: "Позицію буде приховано зі списку вибору в редакторі документів.",
                vi: "Mục này sẽ bị ẩn khỏi danh sách chọn trong trình soạn chứng từ.",
              }),
              confirmLabel: t("common.action.archive"),
              cancelLabel: t("common.action.cancel"),
              destructive: true,
            }),
          );
          if (!confirmed) return;

          const op = archiveListOperation(item, includeArchived);
          const applied = listOps.apply(optimisticRef.current, item.id, op);
          setOptimistic(applied.state);
          optimisticRef.current = applied.state;

          const res = yield* Effect.promise(() =>
            api.run((client) =>
              client.priceList.archive({ params: inWorkspace(workspaceId, { itemId: item.id }) }),
            ),
          );
          if (res._tag === "Ok") {
            const confirmedState = listOps.confirm(optimisticRef.current, applied.seq);
            setOptimistic(confirmedState);
            optimisticRef.current = confirmedState;
            overlay.toast(t("common.toast.archived", { name: item.name }));
            closeArchivedItemEditor(form?.editingId, item.id, closeEditor);
          } else {
            const rolledBack = listOps.rollback(optimisticRef.current, applied.seq);
            setOptimistic(rolledBack);
            optimisticRef.current = rolledBack;
            overlay.toast(text(describeError(res.error).text));
          }
        }),
      ),
    [
      api,
      closeEditor,
      form?.editingId,
      includeArchived,
      local,
      optimisticRef,
      overlay,
      setOptimistic,
      t,
      text,
      workspaceId,
    ],
  );

  return handleArchive;
}

function usePriceListAutosave(ctx: PriceListMutationContext & { readonly writable: boolean }) {
  const { formRef } = ctx.draft;

  const adapter = useMemo<WriteAdapter<PriceListFormState | null>>(
    () => ({
      write: (submitted, isCurrent) => writePriceListUpdate(ctx, submitted, isCurrent),
    }),
    [ctx],
  );

  return useAutosave<PriceListFormState | null>({
    adapter,
    getPayload: () => formRef.current,
    validate: () => {
      const current = formRef.current;
      if (current === null || current.editingId === null) return { valid: false };
      return { valid: Rec.keys(validatePriceListForm(current)).length === 0 };
    },
  });
}

const writePriceListUpdate = Effect.fn("PriceList.autosave")(function* (
  {
    api,
    workspaceId,
    writable,
    rows,
    draft,
  }: PriceListMutationContext & { readonly writable: boolean },
  submitted: PriceListFormState | null,
  isCurrent: () => boolean,
): Effect.fn.Return<AutosaveAdapterResult> {
  const itemId = submitted?.editingId ?? null;
  if (!writable || submitted === null || itemId === null) {
    return { _tag: "Failed", error: UiError.unexpected() };
  }
  const result = yield* Effect.promise(() =>
    api.store((store) => updatePriceListItem(store, workspaceId, submitted, itemId)),
  );
  if (result._tag === "Err") {
    const view = describeError(result.error);
    if (isCurrent() && view.issues.length > 0) draft.setServerIssues(view.issues);
    return autosaveOutcomeFromError(result.error);
  }
  const written = result.value;
  if (written._tag === "Queued") {
    const intentId = written.intent.id;
    updateDraftTarget(draft, itemId, { queuedIntentId: intentId }, isCurrent());
    return { _tag: "Queued", intentId };
  }
  applySavedPriceListItem(written.value, rows, draft, itemId, isCurrent());
  return { _tag: "Confirmed" };
});

function updateDraftTarget(
  { formRef, setForm }: PriceListMutationContext["draft"],
  submittedId: PriceListFormState["editingId"],
  patch: Partial<Pick<PriceListFormState, "editingId" | "editingRevision" | "queuedIntentId">>,
  mounted: boolean,
) {
  const current = formRef.current;
  if (current === null || current.editingId !== submittedId) return;
  formRef.current = { ...current, ...patch };
  if (mounted) setForm(formRef.current);
}

function applySavedPriceListItem(
  value: Parameters<typeof parsePriceListItem>[0],
  { itemsRemote, optimisticRef, setOptimistic }: PriceListMutationContext["rows"],
  draft: PriceListMutationContext["draft"],
  submittedId: PriceListFormState["editingId"],
  mounted: boolean,
) {
  const saved = parsePriceListItem(value);
  if (saved !== null) {
    updateDraftTarget(
      draft,
      submittedId,
      {
        editingId: saved.id,
        editingRevision: saved.revision,
        queuedIntentId: undefined,
      },
      mounted,
    );
    if (!mounted) return;
    const next = listOps.rebase(
      optimisticRef.current,
      Arr.map(optimisticRef.current.base, (i) => (i.id === saved.id ? saved : i)),
    );
    setOptimistic(next);
    optimisticRef.current = next;
  }
  if (mounted) itemsRemote.reload();
}

function usePriceListClose(
  draft: ReturnType<typeof usePriceListDraft>,
  autosave: ReturnType<typeof usePriceListAutosave>,
  dirtyRef: { current: boolean },
) {
  const [pendingClose, setPendingClose] = useState<boolean>(false);
  const tag = closeStatus(autosave.state.status);

  const busy = tag === "Dirty" || tag === "Saving";
  useEffect(() => {
    if (busy) return;
    dirtyRef.current = false;
    if (!pendingClose) return;
    setPendingClose(false);
    if (tag === "Saved" || tag === "Clean") draft.closeEditor();
  }, [busy, dirtyRef, draft, pendingClose, tag]);

  const closeEditor = useCallback(() => {
    const current = draft.formRef.current;
    if (current === null || current.editingId === null) {
      draft.closeEditor();
      return;
    }
    if (dirtyRef.current || busy) {
      setPendingClose(true);
      autosave.flush();
      return;
    }
    setPendingClose(false);
    draft.closeEditor();
    autosave.markReloaded();
  }, [autosave, busy, dirtyRef, draft]);

  return { closeEditor, clearPendingClose: () => setPendingClose(false) };
}

function useReloadPriceListItem({
  workspaceId,
  draft,
  rows,
  openEdit,
}: Pick<PriceListMutationContext, "workspaceId" | "draft" | "rows"> & {
  readonly openEdit: (item: PriceListItemRecord) => void;
}) {
  const validate = useConflictReload({ scope: workspaceId, draft: draft.form });
  return () => {
    const editingId = draft.form?.editingId;
    if (!Predicate.isString(editingId) || draft.savingRef.current) return;
    validate(
      (store) => reloadPriceListItem({ store, workspaceId, editingId }),
      (item) => {
        if (item === undefined) draft.closeEditor();
        else openEdit(item);
        rows.itemsRemote.reload();
      },
    );
  };
}
