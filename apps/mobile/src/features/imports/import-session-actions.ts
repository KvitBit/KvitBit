import type {
  ImportCheckResponse,
  ImportReplacePreview,
  ImportResolution,
  ImportSessionSummary,
  ImportSessionView,
} from "@kvitbit/api-contract";
import type { Locale, WorkspaceId } from "@kvitbit/domain/contract";
import { inWorkspace, type UiError } from "@kvitbit/ui-port/api";
import {
  describeImportSessionError,
  findImportIssue,
  type ImportFile,
  type ImportInspection,
  type ImportProvider,
  type ImportSelection,
  type ImportSessionErrorView,
  importCopy,
  importSessionCopy,
  isImportSessionClosed,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ApiRunner } from "../../runtime/api-runtime";
import { type PickedImportFile, pickImportFiles, pickReplacementFile } from "./import-files";
import {
  fetchSession,
  fetchSessions,
  makeImportRequestKey,
  postAbandonSession,
  postCheckSession,
  postPreviewSessionFile,
  postReplaceSessionFile,
  postResolveSession,
  postStartSession,
} from "./import-session-api";

export interface ReviewStep {
  readonly provider: ImportProvider;
  readonly inspection: ImportInspection;
}

type SessionViewMode =
  | { readonly kind: "root" }
  | { readonly kind: "issue"; readonly issueId: string }
  | {
      readonly kind: "replace_file";
      readonly fileId: string;
      readonly returnToIssueId: string | null;
    }
  | { readonly kind: "abandon" };

export type ImportStep =
  | { readonly tag: "choose" }
  | { readonly tag: "upload"; readonly provider: ImportProvider }
  | (ReviewStep & { readonly tag: "lossy" | "preview" })
  | {
      readonly tag: "session";
      readonly session: ImportSessionView;
      readonly view: SessionViewMode;
    };

export type ImportErrorAction = "use_existing" | "resolve" | "replace_file" | "abandon";
export type CheckResults = (typeof ImportCheckResponse.Type)["results"];
export type ReplacePreviewValue = typeof ImportReplacePreview.Type;
type SummaryRow = typeof ImportSessionSummary.Type;

export interface SessionWriteDeps {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly locale: Locale;
  readonly isCurrentScope: () => boolean;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setError: Dispatch<SetStateAction<ImportSessionErrorView | null>>;
  readonly setResolveBlocked: Dispatch<SetStateAction<boolean>>;
}

export const loadSessionsEffect = Effect.fn("imports.loadSessions")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly setSessions: Dispatch<SetStateAction<readonly SummaryRow[]>>;
}) {
  const result = yield* fetchSessions({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
  });
  if (params.deps.isCurrentScope() && result._tag === "Ok") params.setSessions(result.value);
});

export const pickFilesEffect = Effect.fn("imports.pickFiles")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly onPicked: (picked: readonly PickedImportFile[]) => void;
}) {
  const copy = importCopy(params.deps.locale);
  const picked = yield* pickImportFiles().pipe(
    Effect.catch(() => {
      params.deps.setError(makeSimpleError(copy.readError));
      return Effect.succeed<readonly PickedImportFile[] | null>(null);
    }),
  );
  if (picked !== null) params.onPicked(picked);
});

export const inspectFilesEffect = Effect.fn("imports.inspectFiles")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly provider: ImportProvider;
  readonly files: readonly PickedImportFile[];
  readonly startKeyRef: RefObject<string | null>;
  readonly setInclude: Dispatch<SetStateAction<ImportSelection>>;
}) {
  const { files } = params;
  if (!Arr.isReadonlyArrayNonEmpty(files)) return;
  params.deps.setError(null);
  const result = yield* Effect.promise(() =>
    params.deps.api.run((client) =>
      client.imports.inspect({
        params: inWorkspace(params.deps.workspaceId),
        payload: { provider: params.provider, files: payloadFiles(files) },
      }),
    ),
  );
  if (!params.deps.isCurrentScope()) return;
  if (result._tag !== "Ok") {
    params.deps.setError(makeSimpleError(importCopy(params.deps.locale).inspectError));
    return;
  }
  params.startKeyRef.current = null;
  params.setInclude(initialSelection(result.value.preview));
  params.deps.setStep({
    tag: Arr.isReadonlyArrayNonEmpty(result.value.lossyWarnings) ? "lossy" : "preview",
    provider: params.provider,
    inspection: result.value,
  });
});

export const startSessionEffect = Effect.fn("imports.startSession")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly preview: ReviewStep;
  readonly files: readonly PickedImportFile[];
  readonly include: ImportSelection;
  readonly startKeyRef: RefObject<string | null>;
  readonly setFiles: Dispatch<SetStateAction<readonly PickedImportFile[]>>;
}) {
  if (!Arr.isReadonlyArrayNonEmpty(params.files)) return;
  params.deps.setError(null);
  const requestKey = params.startKeyRef.current ?? makeImportRequestKey();
  params.startKeyRef.current = requestKey;
  const result = yield* postStartSession({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    requestKey,
    provider: params.preview.provider,
    files: payloadFiles(params.files),
    include: params.include,
  });
  if (!params.deps.isCurrentScope()) return;
  if (result._tag !== "Ok") {
    params.deps.setError(
      describeImportSessionError({ error: result.error, locale: params.deps.locale }),
    );
    return;
  }
  params.startKeyRef.current = null;
  params.setFiles([]);
  params.deps.setResolveBlocked(false);
  params.deps.setStep({ tag: "session", session: result.value, view: { kind: "root" } });
});

export const openSessionEffect = Effect.fn("imports.openSession")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly sessionId: string;
}) {
  params.deps.setError(null);
  const result = yield* fetchSession({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    sessionId: params.sessionId,
  });
  if (!params.deps.isCurrentScope()) return;
  if (result._tag !== "Ok") {
    params.deps.setError(
      describeImportSessionError({ error: result.error, locale: params.deps.locale }),
    );
    return;
  }
  params.deps.setResolveBlocked(false);
  params.deps.setStep({ tag: "session", session: result.value, view: { kind: "root" } });
});

export const reloadSessionEffect = Effect.fn("imports.reloadSession")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly sessionId: string;
  readonly clearError: boolean;
  readonly quiet: boolean;
}) {
  const result = yield* fetchSession({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    sessionId: params.sessionId,
  });
  if (!params.deps.isCurrentScope()) return;
  if (result._tag === "Ok") {
    applyPollResult({
      deps: params.deps,
      sessionId: params.sessionId,
      fresh: result.value,
      clearError: params.clearError,
    });
    return;
  }
  if (!params.quiet) {
    params.deps.setError(
      describeImportSessionError({ error: result.error, locale: params.deps.locale }),
    );
  }
});

export const checkResolutionsEffect = Effect.fn("imports.checkResolutions")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly sessionId: string;
  readonly resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>;
  readonly onResult: (results: CheckResults | null) => void;
}) {
  const result = yield* postCheckSession({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    sessionId: params.sessionId,
    resolutions: params.resolutions,
  });
  if (!params.deps.isCurrentScope()) return;
  params.onResult(result._tag === "Ok" ? result.value.results : null);
});

export const resolveIssuesEffect = Effect.fn("imports.resolveIssues")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly session: ImportSessionView;
  readonly resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>;
  readonly action: ImportErrorAction;
}) {
  params.deps.setError(null);
  const result = yield* postResolveSession({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    sessionId: params.session.id,
    revision: params.session.revision,
    resolutions: params.resolutions,
  });
  if (!params.deps.isCurrentScope()) return;
  if (result._tag === "Ok") {
    params.deps.setResolveBlocked(false);
    params.deps.setStep({ tag: "session", session: result.value, view: { kind: "root" } });
    return;
  }
  yield* handleWriteFailure({
    deps: params.deps,
    sessionId: params.session.id,
    error: result.error,
    action: params.action,
  });
});

export const previewReplacementEffect = Effect.fn("imports.previewReplacement")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly session: ImportSessionView;
  readonly fileId: string;
  readonly onPicked: (file: PickedImportFile, preview: ReplacePreviewValue) => void;
}) {
  params.deps.setError(null);
  const picked = yield* pickReplacementFile().pipe(Effect.orElseSucceed(() => null));
  if (picked === null || !params.deps.isCurrentScope()) return;
  const result = yield* postPreviewSessionFile({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    sessionId: params.session.id,
    fileId: params.fileId,
    revision: params.session.revision,
    file: { name: picked.name, content: picked.content },
  });
  if (!params.deps.isCurrentScope()) return;
  if (result._tag === "Ok") {
    params.onPicked(picked, result.value);
    return;
  }
  yield* handleWriteFailure({
    deps: params.deps,
    sessionId: params.session.id,
    error: result.error,
    action: "replace_file",
  });
});

export const applyReplacementEffect = Effect.fn("imports.applyReplacement")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly session: ImportSessionView;
  readonly fileId: string;
  readonly file: PickedImportFile;
}) {
  params.deps.setError(null);
  const result = yield* postReplaceSessionFile({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    sessionId: params.session.id,
    fileId: params.fileId,
    revision: params.session.revision,
    file: { name: params.file.name, content: params.file.content },
  });
  if (!params.deps.isCurrentScope()) return;
  if (result._tag === "Ok") {
    params.deps.setResolveBlocked(false);
    params.deps.setStep({ tag: "session", session: result.value, view: { kind: "root" } });
    return;
  }
  yield* handleWriteFailure({
    deps: params.deps,
    sessionId: params.session.id,
    error: result.error,
    action: "replace_file",
  });
});

export const abandonSessionEffect = Effect.fn("imports.abandonSession")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly session: ImportSessionView;
}) {
  params.deps.setError(null);
  const result = yield* postAbandonSession({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    sessionId: params.session.id,
    revision: params.session.revision,
  });
  if (!params.deps.isCurrentScope()) return;
  if (result._tag === "Ok") {
    params.deps.setResolveBlocked(false);
    params.deps.setStep({ tag: "session", session: result.value, view: { kind: "root" } });
    return;
  }
  yield* handleWriteFailure({
    deps: params.deps,
    sessionId: params.session.id,
    error: result.error,
    action: "abandon",
  });
});

const payloadFiles = (files: Arr.NonEmptyReadonlyArray<PickedImportFile>) =>
  Arr.map(files, ({ name, content }): ImportFile => ({ name, content }));

const initialSelection = (preview: ImportInspection["preview"]): ImportSelection => {
  const contacts = preview.contactsTotal > 0;
  const documents = contacts && preview.invoicesCount + preview.proformasCount > 0;
  const expenses = preview.expensesCount > 0;
  return {
    contacts,
    documents,
    expenses,
    payments: preview.paymentsCount > 0 && (documents || expenses),
  };
};

const makeSimpleError = (message: string): ImportSessionErrorView => ({
  kind: "unexpected",
  message,
  shouldReload: false,
  reloadLabel: null,
  retryable: true,
});

const reconcileSessionView = (
  fresh: ImportSessionView,
  currentView: SessionViewMode,
): SessionViewMode => {
  if (currentView.kind === "root") return currentView;
  if (currentView.kind === "abandon") {
    return isImportSessionClosed(fresh.state) || fresh.state === "abandoning"
      ? { kind: "root" }
      : currentView;
  }
  if (fresh.state !== "review") return { kind: "root" };
  if (currentView.kind === "issue") {
    return findImportIssue({ session: fresh, issueId: currentView.issueId }) !== null
      ? currentView
      : { kind: "root" };
  }
  return Arr.some(fresh.files, (file) => file.id === currentView.fileId)
    ? currentView
    : { kind: "root" };
};

const applyPollResult = (params: {
  readonly deps: SessionWriteDeps;
  readonly sessionId: string;
  readonly fresh: ImportSessionView;
  readonly clearError: boolean;
}): void => {
  params.deps.setResolveBlocked(false);
  if (params.clearError) params.deps.setError(null);
  params.deps.setStep((current) =>
    current.tag === "session" &&
    current.session.id === params.sessionId &&
    // A slow poll can answer after a decision has already moved the session on.
    params.fresh.revision >= current.session.revision
      ? {
          ...current,
          session: params.fresh,
          view: reconcileSessionView(params.fresh, current.view),
        }
      : current,
  );
};

const handleWriteFailure = Effect.fn("imports.handleWriteFailure")(function* (params: {
  readonly deps: SessionWriteDeps;
  readonly sessionId: string;
  readonly error: UiError;
  readonly action: ImportErrorAction;
}) {
  const described = describeImportSessionError({
    error: params.error,
    locale: params.deps.locale,
    action: params.action,
  });
  const fresh = yield* fetchSession({
    api: params.deps.api,
    workspaceId: params.deps.workspaceId,
    sessionId: params.sessionId,
  });
  if (!params.deps.isCurrentScope()) return;
  if (fresh._tag === "Ok") {
    params.deps.setResolveBlocked(false);
    params.deps.setError(described);
    params.deps.setStep((current) =>
      current.tag === "session" && current.session.id === params.sessionId
        ? {
            ...current,
            session: fresh.value,
            view: reconcileSessionView(fresh.value, current.view),
          }
        : current,
    );
    return;
  }
  params.deps.setResolveBlocked(true);
  params.deps.setError({
    ...described,
    shouldReload: true,
    reloadLabel: importSessionCopy(params.deps.locale).errors.reloadImport,
  });
});
