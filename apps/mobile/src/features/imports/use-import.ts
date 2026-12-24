import type { ImportResolution, ImportSessionView } from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import {
  type ImportInspection,
  type ImportProvider,
  type ImportSelection,
  type ImportSessionErrorView,
  type ImportSessionSummaryValue,
  toggleImportCategory,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { copyToClipboard } from "../../platform/clipboard";
import { type KeyValueStorage, useKeyValueStorage } from "../../platform/key-value-storage";
import { type ApiRunner, useApi } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";
import { useWorkspace } from "../../workspace/workspace-provider";
import { forkFeatureEffect } from "../shared/ui-effect";
import type { PickedImportFile } from "./import-files";
import {
  abandonSessionEffect,
  applyReplacementEffect,
  type CheckResults,
  checkResolutionsEffect,
  type ImportErrorAction,
  type ImportStep,
  inspectFilesEffect,
  loadSessionsEffect,
  openSessionEffect,
  pickFilesEffect,
  previewReplacementEffect,
  type ReplacePreviewValue,
  type ReviewStep,
  reloadSessionEffect,
  resolveIssuesEffect,
  type SessionWriteDeps,
  startSessionEffect,
} from "./import-session-actions";
import {
  clearLegacyPendingImport,
  fetchSessions,
  postAcknowledgeSession,
} from "./import-session-api";
import { useImportSessionPolling, useSessionTransitionHints } from "./use-import-session-polling";

export type {
  ImportErrorAction,
  ImportStep,
} from "./import-session-actions";

export const importCategories = ["contacts", "documents", "payments", "expenses"] as const;
export type CopyFeedback = "idle" | "copied" | "failed";

type Operation =
  | "pick"
  | "inspect"
  | "start"
  | "open"
  | "resolve"
  | "replace_preview"
  | "replace_apply"
  | "abandon"
  | "reload";

const includeNone: ImportSelection = {
  contacts: false,
  documents: false,
  payments: false,
  expenses: false,
};

export function useImportWizard() {
  const { workspace } = useWorkspace();
  const userId = sessionUserId(useSession().state);
  const scopeKey = `${userId ?? ""}:${workspace.id}`;
  const api = useApi();
  const storage = useKeyValueStorage();
  const { locale } = useI18n();
  const state = useWizardState(scopeKey);
  const { busy, run } = useImportOperation();

  const deps: SessionWriteDeps = {
    api,
    workspaceId: workspace.id,
    locale,
    isCurrentScope: () => state.scopeRef.current === scopeKey,
    setStep: state.setStep,
    setError: state.setError,
    setResolveBlocked: state.setResolveBlocked,
  };

  useScopeBootstrap({ api, storage, userId, workspaceId: workspace.id, scopeKey, state });

  const sessionPoll = sessionPollingTarget(state.step);
  const hints = useSessionTransitionHints(sessionPoll.session);
  const { online } = useImportSessionPolling({
    session: sessionPoll.session,
    pauseIdle: sessionPoll.pauseIdle,
    onPoll: () => pollActiveSession(deps, sessionPoll.session),
  });

  const loadSessions = () =>
    forkFeatureEffect(loadSessionsEffect({ deps, setSessions: state.setSessions }));
  const pick = (onPicked: (picked: readonly PickedImportFile[]) => void) =>
    forkFeatureEffect(run("pick", pickFilesEffect({ deps, onPicked })));
  const leaveToChoose = (acknowledgeSessionId?: string | null) =>
    leaveWizardToChoose({
      api,
      workspaceId: workspace.id,
      acknowledgeSessionId,
      state,
      loadSessions,
    });

  return {
    step: state.step,
    sessions: state.sessions,
    files: state.files,
    include: state.include,
    busy,
    error: state.error,
    resolveBlocked: state.resolveBlocked,
    copyFeedback: state.copyFeedback,
    online,
    resumedItem: hints.resumedItem,
    cameFromChecking: hints.cameFromChecking,
    ...buildSessionHandlers({ deps, run, state, loadSessions, pick }),
    ...buildNavigationHandlers({ state, pick, leaveToChoose }),
  };
}

export type ImportWizardController = ReturnType<typeof useImportWizard>;

function useWizardState(scopeKey: string) {
  const scopeRef = useRef(scopeKey);
  const startKeyRef = useRef<string | null>(null);
  const subBackRef = useRef<(() => boolean) | null>(null);
  const [step, setStep] = useState<ImportStep>({ tag: "choose" });
  const [sessions, setSessions] = useState<readonly ImportSessionSummaryValue[]>([]);
  const [files, setFiles] = useState<readonly PickedImportFile[]>([]);
  const [include, setInclude] = useState(includeNone);
  const [error, setError] = useState<ImportSessionErrorView | null>(null);
  const [resolveBlocked, setResolveBlocked] = useState<boolean>(false);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>("idle");
  return {
    scopeRef,
    startKeyRef,
    subBackRef,
    step,
    setStep,
    sessions,
    setSessions,
    files,
    setFiles,
    include,
    setInclude,
    error,
    setError,
    resolveBlocked,
    setResolveBlocked,
    copyFeedback,
    setCopyFeedback,
  };
}

type WizardState = ReturnType<typeof useWizardState>;

const sessionPollingTarget = (step: ImportStep) =>
  step.tag === "session"
    ? { session: step.session, pauseIdle: step.view.kind !== "root" }
    : { session: null, pauseIdle: false };

const pollActiveSession = (deps: SessionWriteDeps, session: ImportSessionView | null): void => {
  if (session === null) return;
  forkFeatureEffect(
    reloadSessionEffect({ deps, sessionId: session.id, clearError: false, quiet: true }),
  );
};

const sessionUserId = (session: ReturnType<typeof useSession>["state"]): string | null =>
  session.status === "signed-in" ? session.user.id : null;

const replaceRejectedFiles = ({
  files,
  detected,
  replacement,
}: {
  readonly files: readonly PickedImportFile[];
  readonly detected: ImportInspection["detectedFiles"];
  readonly replacement: readonly PickedImportFile[];
}): readonly PickedImportFile[] => [
  ...Arr.filter(files, (_, index) => detected[index]?.lossy !== true),
  ...replacement,
];

function useImportOperation() {
  const active = useRef<Operation | null>(null);
  const [busy, setBusy] = useState<Operation | null>(null);
  const run = Effect.fn("imports.nativeOperation")(function* (
    operation: Operation,
    effect: Effect.Effect<unknown>,
  ) {
    if (active.current !== null) return;
    active.current = operation;
    setBusy(operation);
    yield* Effect.ensuring(
      effect,
      Effect.sync(() => {
        active.current = null;
        setBusy(null);
      }),
    );
  });
  return { busy, run };
}

function useScopeBootstrap(params: {
  readonly api: ApiRunner;
  readonly storage: KeyValueStorage;
  readonly userId: string | null;
  readonly workspaceId: WorkspaceId;
  readonly scopeKey: string;
  readonly state: WizardState;
}) {
  const { api, storage, userId, workspaceId, scopeKey, state } = params;
  const {
    scopeRef,
    startKeyRef,
    subBackRef,
    setStep,
    setSessions,
    setFiles,
    setInclude,
    setError,
    setResolveBlocked,
    setCopyFeedback,
  } = state;

  useEffect(() => {
    if (scopeRef.current !== scopeKey) {
      scopeRef.current = scopeKey;
      startKeyRef.current = null;
      subBackRef.current = null;
      setStep({ tag: "choose" });
      setSessions([]);
      setFiles([]);
      setInclude(includeNone);
      setError(null);
      setResolveBlocked(false);
      setCopyFeedback("idle");
    }
    forkFeatureEffect(clearLegacyPendingImport({ storage, userId, workspaceId }));
    forkFeatureEffect(
      fetchSessions({ api, workspaceId }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (scopeRef.current !== scopeKey) return;
            if (result._tag === "Ok") setSessions(result.value);
          }),
        ),
      ),
    );
  }, [
    api,
    scopeKey,
    scopeRef,
    setCopyFeedback,
    setError,
    setFiles,
    setInclude,
    setResolveBlocked,
    setSessions,
    setStep,
    startKeyRef,
    storage,
    subBackRef,
    userId,
    workspaceId,
  ]);
}

function leaveWizardToChoose(params: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly acknowledgeSessionId: string | null | undefined;
  readonly state: WizardState;
  readonly loadSessions: () => void;
}) {
  const { state } = params;
  state.startKeyRef.current = null;
  state.setError(null);
  state.setResolveBlocked(false);
  state.setCopyFeedback("idle");
  state.setFiles([]);
  state.setInclude(includeNone);
  state.setStep({ tag: "choose" });
  const ackId = params.acknowledgeSessionId;
  if (ackId !== undefined && ackId !== null) {
    forkFeatureEffect(
      postAcknowledgeSession({
        api: params.api,
        workspaceId: params.workspaceId,
        sessionId: ackId,
      }).pipe(Effect.ensuring(Effect.sync(params.loadSessions))),
    );
    return;
  }
  params.loadSessions();
}

function buildSessionHandlers(params: {
  readonly deps: SessionWriteDeps;
  readonly run: (operation: Operation, effect: Effect.Effect<unknown>) => Effect.Effect<void>;
  readonly state: WizardState;
  readonly loadSessions: () => void;
  readonly pick: (onPicked: (picked: readonly PickedImportFile[]) => void) => void;
}) {
  const { deps, run, state, loadSessions, pick } = params;
  const { files, include, resolveBlocked, startKeyRef, setFiles, setInclude, setCopyFeedback } =
    state;

  return {
    loadSessions,
    pick,
    inspect: (provider: ImportProvider) =>
      forkFeatureEffect(
        run("inspect", inspectFilesEffect({ deps, provider, files, startKeyRef, setInclude })),
      ),
    startSession: (preview: ReviewStep) =>
      forkFeatureEffect(
        run("start", startSessionEffect({ deps, preview, files, include, startKeyRef, setFiles })),
      ),
    openSession: (sessionId: string) =>
      forkFeatureEffect(run("open", openSessionEffect({ deps, sessionId }))),
    reloadSession: (sessionId: string, clearError = true) =>
      forkFeatureEffect(
        run("reload", reloadSessionEffect({ deps, sessionId, clearError, quiet: false })),
      ),
    checkResolutions: (
      sessionId: string,
      resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>,
      onResult: (results: CheckResults | null) => void,
    ) => forkFeatureEffect(checkResolutionsEffect({ deps, sessionId, resolutions, onResult })),
    resolveIssues: (
      session: ImportSessionView,
      resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>,
      action: ImportErrorAction = "resolve",
    ) => {
      if (resolveBlocked) return;
      forkFeatureEffect(
        run("resolve", resolveIssuesEffect({ deps, session, resolutions, action })),
      );
    },
    pickAndPreviewReplacement: (
      session: ImportSessionView,
      fileId: string,
      onPicked: (file: PickedImportFile, preview: ReplacePreviewValue) => void,
    ) =>
      forkFeatureEffect(
        run("replace_preview", previewReplacementEffect({ deps, session, fileId, onPicked })),
      ),
    applyReplacement: (session: ImportSessionView, fileId: string, file: PickedImportFile) => {
      if (resolveBlocked) return;
      forkFeatureEffect(
        run("replace_apply", applyReplacementEffect({ deps, session, fileId, file })),
      );
    },
    abandonSession: (session: ImportSessionView) => {
      if (resolveBlocked) return;
      forkFeatureEffect(run("abandon", abandonSessionEffect({ deps, session })));
    },
    copyReference: (reference: string) =>
      forkFeatureEffect(
        copyToClipboard(reference).pipe(
          Effect.tap((copied) => Effect.sync(() => setCopyFeedback(copied ? "copied" : "failed"))),
        ),
      ),
  };
}

function stepBackTransition(params: {
  readonly step: ImportStep;
  readonly subBackRef: RefObject<(() => boolean) | null>;
  readonly startKeyRef: RefObject<string | null>;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setError: Dispatch<SetStateAction<ImportSessionErrorView | null>>;
  readonly openIssue: (issueId: string) => void;
  readonly backToSessionRoot: () => void;
  readonly leaveToChoose: (ackId?: string | null) => void;
}): boolean {
  if (params.subBackRef.current?.() === true) return true;
  const { step } = params;
  if (step.tag === "session") {
    if (step.view.kind === "replace_file" && step.view.returnToIssueId !== null) {
      params.openIssue(step.view.returnToIssueId);
      return true;
    }
    if (step.view.kind !== "root") {
      params.backToSessionRoot();
      return true;
    }
    const shouldAck = step.session.state === "expired" || step.session.state === "abandoned";
    params.leaveToChoose(shouldAck ? step.session.id : null);
    return true;
  }
  if (step.tag === "preview" || step.tag === "lossy") {
    params.startKeyRef.current = null;
    params.setError(null);
    params.setStep({ tag: "upload", provider: step.provider });
    return true;
  }
  if (step.tag === "upload") {
    params.leaveToChoose();
    return true;
  }
  return false;
}

function buildNavigationHandlers(params: {
  readonly state: WizardState;
  readonly pick: (onPicked: (picked: readonly PickedImportFile[]) => void) => void;
  readonly leaveToChoose: (ackId?: string | null) => void;
}) {
  const { state } = params;
  const openIssue = (issueId: string) => {
    state.setError(null);
    state.setResolveBlocked(false);
    state.setStep((current) =>
      current.tag === "session" ? { ...current, view: { kind: "issue", issueId } } : current,
    );
  };

  const backToSessionRoot = () => {
    state.setError(null);
    state.setResolveBlocked(false);
    state.setStep((current) =>
      current.tag === "session" ? { ...current, view: { kind: "root" } } : current,
    );
  };

  return {
    choose: (provider: ImportProvider) => {
      state.startKeyRef.current = null;
      state.setError(null);
      state.setCopyFeedback("idle");
      state.setFiles([]);
      state.setInclude(includeNone);
      state.setStep({ tag: "upload", provider });
    },
    addFiles: () =>
      params.pick((incoming) => {
        state.startKeyRef.current = null;
        state.setFiles((current) => [...current, ...incoming]);
      }),
    remove: (index: number) => {
      state.startKeyRef.current = null;
      state.setFiles((current) => Arr.remove(current, index));
    },
    replaceLossy: ({ provider, inspection }: ReviewStep) => {
      state.startKeyRef.current = null;
      state.setStep({ tag: "upload", provider });
      params.pick((replacement) => {
        if (replacement.length === 0) return;
        state.setFiles(
          replaceRejectedFiles({
            files: state.files,
            detected: inspection.detectedFiles,
            replacement,
          }),
        );
      });
    },
    acceptLossy: (review: ReviewStep) => {
      state.startKeyRef.current = null;
      state.setError(null);
      state.setStep({ ...review, tag: "preview" });
    },
    toggle: ({
      preview,
      category,
    }: {
      readonly preview: ImportInspection["preview"];
      readonly category: keyof ImportSelection;
    }) => {
      state.startKeyRef.current = null;
      state.setInclude((include) => toggleImportCategory({ preview, include, category }));
    },
    back: (provider: ImportProvider) => {
      state.startKeyRef.current = null;
      state.setError(null);
      state.setStep({ tag: "upload", provider });
    },
    restart: () => params.leaveToChoose(),
    leaveSession: (session: ImportSessionView) =>
      params.leaveToChoose(
        session.state === "expired" || session.state === "abandoned" ? session.id : null,
      ),
    openIssue,
    openFileReplacement: (fileId: string, returnToIssueId: string | null = null) => {
      state.setError(null);
      state.setResolveBlocked(false);
      state.setStep((current) =>
        current.tag === "session"
          ? { ...current, view: { kind: "replace_file", fileId, returnToIssueId } }
          : current,
      );
    },
    openAbandon: () => {
      state.setError(null);
      state.setStep((current) =>
        current.tag === "session" ? { ...current, view: { kind: "abandon" } } : current,
      );
    },
    backToSessionRoot,
    goBack: () =>
      stepBackTransition({
        step: state.step,
        subBackRef: state.subBackRef,
        startKeyRef: state.startKeyRef,
        setStep: state.setStep,
        setError: state.setError,
        openIssue,
        backToSessionRoot,
        leaveToChoose: params.leaveToChoose,
      }),
    registerSubBack: (handler: (() => boolean) | null) => {
      state.subBackRef.current = handler;
    },
  };
}
