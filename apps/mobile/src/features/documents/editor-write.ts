import type {
  DocumentId,
  DocumentInput,
  DocumentPatch,
  DocumentView,
} from "@kvitbit/domain/contract";
import {
  describeError,
  idempotencyHeaders,
  ifMatchHeaders,
  type UiError,
} from "@kvitbit/ui-port/api";
import type { Written } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as EffectRecord from "effect/Record";
import * as Struct from "effect/Struct";
import type { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { editorWrite, unwrapWritten, type useApi } from "../../runtime/api-runtime";
import {
  fromMobilePromise,
  runRequestIntent,
  settlesRequestIntent,
} from "../../runtime/request-intent";
import type { useOverlay } from "../../ui";
import type { useWorkspace } from "../../workspace/workspace-provider";
import { type AutosaveAdapterResult, autosaveOutcomeFromError } from "../shared/use-autosave";
import { runFeatureEffect } from "../ui-effect";
import {
  buildDocumentInput,
  buildDocumentPatch,
  buildPendingDocumentPatch,
  type EditorDraft,
  type EditorValidation,
} from "./editor-model";
import type { EditorReferences } from "./editor-references";
import type { DocumentEditorProps, EditorControls } from "./editor-state";
import {
  requestErrorText,
  type useRequestMutation,
  type useRequestOwner,
} from "./request-mutation";
import { recordImportedDraftWrite } from "./template-import";

type WriteIntent = "save" | "issue";

interface EditorWriteContext {
  pendingDraftBaseline: { current: { intentId: string; draft: EditorDraft } | null };
  mode: DocumentEditorProps["mode"];
  workspace: ReturnType<typeof useWorkspace>["workspace"];
  i18n: ReturnType<typeof useI18n>;
  overlay: ReturnType<typeof useOverlay>;
  run: ReturnType<typeof useApi>["run"];
  store: ReturnType<typeof useApi>["store"];
  runMutation: ReturnType<typeof useRequestMutation>;
  requestOwner: ReturnType<typeof useRequestOwner>;
  references: EditorReferences;
  controls: EditorControls;
}

export function editorWrites({
  context,
  draft,
  validation,
  canSubmit = true,
}: {
  readonly context: EditorWriteContext;
  readonly draft: EditorDraft | null;
  readonly validation: EditorValidation | null;
  readonly canSubmit?: boolean;
}) {
  const {
    busyMode,
    pendingCheckpoint,
    setBannerError,
    setBusyMode,
    setPendingCheckpoint,
    setServerIssues,
    setValidationShown,
    submitting,
  } = context.controls;

  const finishWrite = Effect.sync(() => {
    submitting.current = false;
    setBusyMode(null);
  });

  const submit = Effect.fn("submitDocument")(function* (intent: WriteIntent) {
    if (
      !canSubmit ||
      draft === null ||
      validation === null ||
      submitting.current ||
      pendingCheckpoint !== null
    )
      return;
    if (intent === "issue" && context.pendingDraftBaseline.current !== null) {
      setBannerError(
        context.i18n.local({
          cs: "Nejdřív se musí návrh synchronizovat. Potom jej otevřete ze seznamu dokladů a vystavte.",
          en: "This draft must sync first. Reopen it from Documents before issuing it.",
          pl: "Ten szkic musi się najpierw zsynchronizować. Następnie otwórz go z listy dokumentów i wystaw.",
          sk: "Tento návrh sa musí najskôr synchronizovať. Potom ho otvorte v zozname dokladov a vystavte.",
          uk: "Спочатку чернетка має синхронізуватися. Потім відкрийте її зі списку документів, щоб виставити.",
          vi: "Bản nháp cần đồng bộ trước. Sau đó hãy mở lại từ Danh sách chứng từ để phát hành.",
        }),
      );
      return;
    }
    setValidationShown(true);
    setBannerError(null);
    setServerIssues([]);
    if (validation.hasErrors) return;

    submitting.current = true;
    setBusyMode(intent);
    yield* saveOrIssue(context, draft, intent).pipe(Effect.ensuring(finishWrite));
  }, runFeatureEffect);

  const retryCheckpoint = Effect.fn("retryCheckpoint")(function* () {
    if (pendingCheckpoint === null || submitting.current) return;
    submitting.current = true;
    setBusyMode("save");
    yield* recordImportedDraftWrite(...pendingCheckpoint).pipe(
      Effect.tap(() => Effect.sync(() => setPendingCheckpoint(null))),
      // Keep the acknowledged revision and retry only its local checkpoint.
      Effect.ignore,
      Effect.ensuring(finishWrite),
    );
  }, runFeatureEffect);

  const autosaveWrite = (currentDraft: EditorDraft | null, isCurrent: () => boolean) =>
    autosaveDraftWrite(context, currentDraft, isCurrent);

  return { submit, retryCheckpoint, busyMode, autosaveWrite };
}

function autosaveDraftWrite(
  context: EditorWriteContext,
  currentDraft: EditorDraft | null,
  isCurrent: () => boolean,
): Effect.Effect<AutosaveAdapterResult<DocumentView>> {
  const { pendingCheckpoint, setBannerError, setServerIssues, submitting } = context.controls;
  return Effect.gen(function* () {
    if (currentDraft === null || submitting.current || pendingCheckpoint !== null) {
      return { _tag: "Confirmed" as const };
    }
    if (isCurrent()) {
      setBannerError(null);
      setServerIssues([]);
    }
    if (context.pendingDraftBaseline.current !== null) {
      return yield* autosavePendingDraft(context, currentDraft, isCurrent);
    }
    if (isNewDocument(context)) return yield* autosaveNewDocument(context, currentDraft, isCurrent);
    return yield* autosaveEditDraft(context, currentDraft, isCurrent);
  }).pipe(
    Effect.orElseSucceed(
      (): AutosaveAdapterResult<DocumentView> => ({
        _tag: "Failed",
        error: { _tag: "Offline" },
      }),
    ),
  );
}

function isNewDocument(context: EditorWriteContext): boolean {
  return context.mode === "new" && context.controls.savedDraft.current === null;
}

function autosaveNewDocument(
  context: EditorWriteContext,
  draft: EditorDraft,
  isCurrent: () => boolean,
): Effect.Effect<AutosaveAdapterResult<DocumentView>> {
  return Effect.gen(function* () {
    const input = buildDocumentInput(draft);
    const result = yield* fromMobilePromise(() => writeQueueableDocument(context, input));
    if (result._tag === "Err") {
      if (isCurrent()) applyWriteError(context, result.error, true);
      return autosaveOutcomeFromError(result.error);
    }
    return autosaveNewDocumentResult(context, draft, result.value, isCurrent);
  }).pipe(
    Effect.orElseSucceed(
      (): AutosaveAdapterResult<DocumentView> => ({
        _tag: "Failed",
        error: { _tag: "Offline" },
      }),
    ),
  );
}

function autosaveNewDocumentResult(
  context: EditorWriteContext,
  draft: EditorDraft,
  written: Written<"documents.createDraft">,
  isCurrent: () => boolean,
): AutosaveAdapterResult<DocumentView> {
  if (written._tag === "Queued")
    return queueNewDocument(context, draft, written.intent.id, isCurrent);
  if (written._tag === "Stale" || written._tag === "Rejected") {
    if (isCurrent()) applyWriteError(context, written.error, false);
    return autosaveOutcomeFromError(written.error);
  }
  return confirmNewDocument(context, draft, written.value, isCurrent);
}

function queueNewDocument(
  context: EditorWriteContext,
  draft: EditorDraft,
  intentId: string,
  isCurrent: () => boolean,
): AutosaveAdapterResult<DocumentView> {
  context.pendingDraftBaseline.current = { intentId, draft };
  if (isCurrent())
    navigate(
      {
        _tag: "DocumentNew",
        ws: context.workspace.slug,
        kind: draft.kind,
        from: { _tag: "Pending", id: intentId },
      },
      { replace: true },
    );
  return { _tag: "Queued", intentId };
}

function confirmNewDocument(
  context: EditorWriteContext,
  draft: EditorDraft,
  created: DocumentView,
  isCurrent: () => boolean,
): AutosaveAdapterResult<DocumentView> {
  if (isCurrent()) context.references.sourceDocRemote.set(created);
  context.controls.savedDoc.current = created;
  context.controls.savedDraft.current = {
    draft,
    id: created.id,
    revision: created.revision,
  };
  return { _tag: "Confirmed", value: created };
}

const saveOrIssue = Effect.fn("saveOrIssue")(function* (
  context: EditorWriteContext,
  draft: EditorDraft,
  intent: WriteIntent,
) {
  const saved =
    context.mode === "new" && context.controls.savedDraft.current === null
      ? yield* createDocument(context, draft, intent)
      : yield* updateDocument(context, draft, intent);
  if (saved === null) return;

  const {
    workspace,
    i18n: { t },
    overlay,
  } = context;
  overlay.toast(
    intent === "issue"
      ? t("documents.issue.done", { number: saved.number ?? "" })
      : t("common.toast.saved"),
  );
  navigate(
    { _tag: "Document", ws: workspace.slug, id: saved.id, tab: "preview" },
    { replace: true },
  );
});

function applyWriteError(context: EditorWriteContext, error: UiError, requestIntent: boolean) {
  const described = describeError(error);
  const { local, text } = context.i18n;
  context.controls.setBannerError(
    requestIntent ? requestErrorText(error, { local, text }) : text(described.text),
  );
  context.controls.setServerIssues(described.issues);
}

function writeNewDocument(context: EditorWriteContext, input: DocumentInput, intent: WriteIntent) {
  const { runMutation, workspace } = context;
  const params = { workspaceId: workspace.id };
  if (intent === "issue") {
    return runMutation("documents.issueFromInput", input, (api, key) =>
      api.documents.issueFromInput({
        params,
        headers: idempotencyHeaders(key),
        payload: { input },
      }),
    );
  }
  const owner = context.requestOwner;
  if (owner === null) {
    return context.store((s) =>
      s
        .write("documents.createDraft", {
          workspaceId: workspace.id,
          payload: input,
        })
        .pipe(
          Effect.flatMap(
            unwrapWritten({ store: s, scope: { _tag: "Workspace", workspaceId: workspace.id } }),
          ),
        ),
    );
  }
  return runRequestIntent(owner, "documents.createDraft", input, (key) =>
    context.store((s) =>
      s
        .write("documents.createDraft", {
          workspaceId: workspace.id,
          requestKey: key,
          payload: input,
        })
        .pipe(
          Effect.flatMap(
            unwrapWritten({ store: s, scope: { _tag: "Workspace", workspaceId: workspace.id } }),
          ),
        ),
    ),
  );
}

function writeQueueableDocument(context: EditorWriteContext, input: DocumentInput) {
  const { requestOwner, workspace } = context;
  const draft = { workspaceId: workspace.id, payload: input };
  const write = (requestKey?: string) =>
    context.store((store) =>
      store.write(
        "documents.createDraft",
        requestKey === undefined ? draft : { ...draft, requestKey },
      ),
    );
  return requestOwner === null
    ? write()
    : runRequestIntent(requestOwner, "documents.createDraft", input, (key) => write(key));
}

function autosavePendingDraft(
  context: EditorWriteContext,
  draft: EditorDraft,
  isCurrent: () => boolean,
): Effect.Effect<AutosaveAdapterResult<DocumentView>> {
  const pending = context.pendingDraftBaseline.current;
  if (pending === null)
    return Effect.succeed({ _tag: "Failed" as const, error: { _tag: "Offline" as const } });
  const { intentId: pendingIntentId, draft: baseline } = pending;
  const patch = buildPendingDocumentPatch(draft, baseline);
  if (EffectRecord.keys<string, DocumentPatch[keyof DocumentPatch]>(patch).length === 0)
    return Effect.succeed({ _tag: "Confirmed" as const });
  return Effect.gen(function* () {
    const result = yield* fromMobilePromise(() =>
      context.store((store) =>
        store.write("documents.editDraft", {
          workspaceId: context.workspace.id,
          documentId: { pendingIntentId },
          expectedRevision: null,
          payload: Struct.omit(patch, ["number", "refreshParties"]),
        }),
      ),
    );
    if (result._tag === "Err") {
      if (isCurrent()) applyWriteError(context, result.error, false);
      return autosaveOutcomeFromError(result.error);
    }
    const written = result.value;
    if (written._tag === "Queued") {
      context.pendingDraftBaseline.current = { intentId: pendingIntentId, draft };
      return { _tag: "Queued" as const, intentId: written.intent.id };
    }
    if (written._tag === "Stale" || written._tag === "Rejected") {
      if (isCurrent()) applyWriteError(context, written.error, false);
      return autosaveOutcomeFromError(written.error);
    }
    const confirmed = written.value;
    context.references.stageValidatedEdit(confirmed);
    context.references.sourceDocRemote.set(confirmed);
    context.controls.savedDoc.current = confirmed;
    context.controls.savedDraft.current = {
      draft,
      id: confirmed.id,
      revision: confirmed.revision,
    };
    context.pendingDraftBaseline.current = null;
    if (isCurrent())
      navigate(
        { _tag: "DocumentEdit", ws: context.workspace.slug, id: confirmed.id },
        { replace: true },
      );
    return { _tag: "Confirmed" as const, value: confirmed };
  }).pipe(
    Effect.orElseSucceed(
      (): AutosaveAdapterResult<DocumentView> => ({
        _tag: "Failed",
        error: { _tag: "Offline" },
      }),
    ),
  );
}

const createDocument = Effect.fnUntraced(function* (
  context: EditorWriteContext,
  draft: EditorDraft,
  intent: WriteIntent,
) {
  const input = buildDocumentInput(draft);
  const result = yield* fromMobilePromise(() => writeNewDocument(context, input, intent));
  if (result._tag === "Ok") return result.value;
  applyWriteError(context, result.error, true);
  return null;
});

function liveDocument(context: EditorWriteContext): DocumentView | null {
  const saved = context.controls.savedDoc.current;
  const original = context.references.originalDoc;
  if (saved !== null && (original === null || saved.revision >= original.revision)) {
    return saved;
  }
  return original;
}

const updateDocument = Effect.fnUntraced(function* (
  context: EditorWriteContext,
  draft: EditorDraft,
  intent: WriteIntent,
) {
  const originalDoc = liveDocument(context);
  const base = context.controls.savedDraft.current;
  if (originalDoc === null || base === null) return null;
  if (base.id !== originalDoc.id || base.revision !== originalDoc.revision) {
    context.controls.setBannerError(
      context.i18n.local({
        cs: "Doklad se během úprav změnil. Otevřete jej znovu a načtěte aktuální verzi.",
        en: "This document changed while you were editing it. Reopen it to load the current revision.",
        pl: "Dokument zmienił się podczas edycji. Otwórz go ponownie, aby wczytać aktualną wersję.",
        sk: "Doklad sa počas úprav zmenil. Otvorte ho znova a načítajte aktuálnu verziu.",
        uk: "Документ змінився, поки ви його редагували. Відкрийте його знову, щоб завантажити актуальну версію.",
        vi: "Chứng từ đã thay đổi trong lúc bạn chỉnh sửa. Hãy mở lại để tải phiên bản hiện tại.",
      }),
    );
    return null;
  }

  const patch =
    base.draft === draft
      ? {}
      : buildDocumentPatch(draft, base.draft, originalDoc, context.workspace.role);
  const edited =
    EffectRecord.keys<string, DocumentPatch[keyof DocumentPatch]>(patch).length > 0
      ? yield* editDocument(context, draft, originalDoc, patch)
      : originalDoc;
  if (edited === null) return null;
  return intent === "issue" && edited.status === "draft"
    ? yield* issueDraft(context, draft, edited)
    : edited;
});

function writeDraftPatch(
  context: EditorWriteContext,
  documentId: DocumentId,
  expectedRevision: number,
  patch: DocumentPatch,
) {
  return context.store((s) =>
    s
      .write("documents.editDraft", {
        workspaceId: context.workspace.id,
        documentId,
        expectedRevision,
        payload: Struct.omit(patch, ["number", "refreshParties"]),
      })
      .pipe(
        Effect.flatMap(
          unwrapWritten({
            store: s,
            scope: { _tag: "Workspace", workspaceId: context.workspace.id },
          }),
        ),
      ),
  );
}

const autosaveEditDraft = Effect.fnUntraced(function* (
  context: EditorWriteContext,
  draft: EditorDraft,
  isCurrent: () => boolean,
) {
  const originalDoc = liveDocument(context);
  const base = context.controls.savedDraft.current;
  if (originalDoc === null || base === null) return { _tag: "Confirmed" as const };
  if (
    base.id !== originalDoc.id ||
    ((context.references.cachedTemplate?.seed ?? null) !== null &&
      base.revision !== originalDoc.revision) ||
    originalDoc.status !== "draft" ||
    originalDoc.locked
  ) {
    return { _tag: "Stale" as const };
  }
  const patch =
    base.draft === draft
      ? {}
      : buildDocumentPatch(draft, base.draft, originalDoc, context.workspace.role);
  if (EffectRecord.keys<string, DocumentPatch[keyof DocumentPatch]>(patch).length === 0) {
    return { _tag: "Confirmed" as const, value: originalDoc };
  }
  const { id, revision } = base;
  const result = yield* fromMobilePromise(() =>
    context.store((store) =>
      store
        .write("documents.editDraft", {
          workspaceId: context.workspace.id,
          documentId: id,
          expectedRevision: revision,
          payload: Struct.omit(patch, ["number", "refreshParties"]),
        })
        .pipe(
          Effect.flatMap(
            editorWrite({ store, scope: { _tag: "Workspace", workspaceId: context.workspace.id } }),
          ),
        ),
    ),
  );
  if (result._tag === "Err") {
    if (isCurrent()) applyWriteError(context, result.error, false);
    return autosaveOutcomeFromError(result.error);
  }
  if (result.value._tag === "Queued")
    return { _tag: "Queued" as const, intentId: result.value.intent.id };
  const ack = yield* acknowledgeWrite(
    context,
    draft,
    result.value.value,
    id,
    revision,
    patch,
    isCurrent,
  );
  return ack === null
    ? ({ _tag: "Failed", error: { _tag: "Offline" } } as const)
    : ({ _tag: "Confirmed", value: ack } as const);
});

const editDocument = Effect.fnUntraced(function* (
  context: EditorWriteContext,
  draft: EditorDraft,
  originalDoc: DocumentView,
  patch: DocumentPatch,
) {
  if (originalDoc.status === "cancelled") return null;
  const { id, revision } = originalDoc;
  const result = yield* fromMobilePromise(() =>
    originalDoc.status === "draft"
      ? writeDraftPatch(context, id, revision, patch)
      : context.run((api) =>
          api.documents.edit({
            status: "issued",
            params: { workspaceId: context.workspace.id, documentId: id },
            headers: ifMatchHeaders(revision),
            payload: patch,
          }),
        ),
  );
  if (result._tag === "Err") {
    applyWriteError(context, result.error, false);
    return null;
  }
  return yield* acknowledgeWrite(context, draft, result.value, id, revision, patch);
});

const issueDraft = Effect.fnUntraced(function* (
  context: EditorWriteContext,
  draft: EditorDraft,
  document: DocumentView,
) {
  const { id, revision } = document;
  const result = yield* fromMobilePromise(() =>
    context.runMutation(`documents.issueDraft:${id}`, { revision }, (api, key) =>
      api.documents.issueDraft({
        params: { workspaceId: context.workspace.id, documentId: id },
        headers: { ...ifMatchHeaders(revision), ...idempotencyHeaders(key) },
        payload: {},
      }),
    ),
  );
  // A refresh may already see the issued document after a lost reply. Replay
  // the original revision and key until the server confirms the outcome.
  context.controls.setIssueBase(settlesRequestIntent(result) ? null : document);
  if (result._tag === "Err") {
    applyWriteError(context, result.error, true);
    return null;
  }
  return yield* acknowledgeWrite(context, draft, result.value, id, revision, null);
});

const acknowledgeWrite = Effect.fnUntraced(function* (
  context: EditorWriteContext,
  draft: EditorDraft,
  updated: DocumentView,
  originalId: DocumentId,
  baseRevision: number,
  patch: DocumentPatch | null,
  isCurrent: () => boolean = () => true,
) {
  const { id, revision } = updated;
  if (isCurrent()) context.references.sourceDocRemote.set(updated);
  context.controls.savedDoc.current = updated;
  context.controls.savedDraft.current = { draft, id, revision };
  return (yield* recordWrite(context, originalId, patch, baseRevision, revision, isCurrent))
    ? updated
    : null;
});

const recordWrite = Effect.fn("recordWrite")(function* (
  context: EditorWriteContext,
  documentId: DocumentId,
  patch: DocumentPatch | null,
  baseRevision: number,
  revision: number,
  isCurrent: () => boolean,
) {
  const {
    requestOwner,
    references: { cachedTemplate },
    controls: { setPendingCheckpoint },
  } = context;
  if (requestOwner === null || (cachedTemplate?.seed ?? null) === null) return true;
  const checkpoint: Parameters<typeof recordImportedDraftWrite> = [
    requestOwner,
    documentId,
    patch,
    baseRevision,
    revision,
  ];
  return yield* recordImportedDraftWrite(...checkpoint).pipe(
    Effect.match({
      onSuccess: () => true,
      onFailure: () => {
        if (isCurrent()) setPendingCheckpoint(checkpoint);
        return false;
      },
    }),
  );
});
