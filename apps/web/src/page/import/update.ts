import type { ImportResolution, ImportSessionView } from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain";
import {
  buildBulkEditResolutions,
  buildChangeSavedNumberResolution,
  buildEditFieldResolution,
  findImportIssue,
  type ImportInspection,
  type ImportSelection,
  type ImportSessionIssue,
  importSessionCopy,
  initBulkSelection,
  isImportSessionClosed,
  toggleBulkSelection,
  toggleImportCategory,
  validateImportFieldValue,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import type { PageCommand } from "../../app/commands";
import { type Intent, Intent_ } from "../../app/intent";
import type { MessageHandlers, PageContext, Route } from "../../app/page";
import { canOpenImport, importHref, importIssueHref, importSessionHref } from "./access";
import {
  abandonSessionCommand,
  acknowledgeSessionCommand,
  checkSessionCommand,
  copyReferenceCommand,
  getSessionCommand,
  inspectFilesCommand,
  legacyRecoverySlotKeys,
  listSessionsCommand,
  previewSessionFileCommand,
  replaceSessionFileCommand,
  resolveSessionCommand,
  startSessionCommand,
} from "./commands";
import {
  emptyIssueDraft,
  ImportMessage,
  type IssueDraft,
  initialChoose,
  initialSessionState,
  type LoadSource,
  type SessionActionKind,
  type SessionError,
  type SessionWizard,
  type UploadWizard,
  type Wizard,
} from "./state";

export interface ImportReturn {
  readonly model: Wizard;
  readonly commands?: readonly PageCommand<ImportMessage>[];
  readonly outMessage?: Intent | undefined;
}

type Handlers = MessageHandlers<ImportMessage, ImportReturn>;
type SettingsRoute = Extract<Route, { readonly _tag: "Settings" }>;

const wsSlugOf = (ctx: PageContext) => ctx.workspace?.slug;

const navigateIfWs = (
  ctx: PageContext,
  path: (ws: NonNullable<PageContext["workspace"]>["slug"]) => string,
  replace = false,
): Intent | undefined => {
  const slug = wsSlugOf(ctx);
  return slug === undefined ? undefined : Intent_.navigate(path(slug), replace);
};

export const hasImportSelection = (include: ImportSelection): boolean =>
  include.contacts || include.documents || include.payments || include.expenses;

const defaultSelection = (inspection: ImportInspection): ImportSelection => {
  const counts = inspection.preview;
  const contacts = counts.contactsTotal > 0;
  const documents = contacts && counts.invoicesCount + counts.proformasCount > 0;
  const expenses = counts.expensesCount > 0;
  return {
    contacts,
    documents,
    expenses,
    payments: counts.paymentsCount > 0 && (documents || expenses),
  };
};

const upload = (
  provider: UploadWizard["provider"],
  files: ReadonlyArray<File> = [],
  picker = 0,
): UploadWizard => ({
  _tag: "Upload",
  provider,
  files,
  picker,
  phase: "idle",
  failure: null,
});

const ensureDraft = (state: SessionWizard, issueId: string): IssueDraft =>
  state.draft !== null && state.draft.issueId === issueId ? state.draft : emptyIssueDraft(issueId);

const currentIssue = (state: SessionWizard): ImportSessionIssue | null => {
  if (state.session === null || state.activeIssueId === null) return null;
  return findImportIssue({ session: state.session, issueId: state.activeIssueId });
};

/** Synchronizes the import wizard model with the current Settings importData URL. */
export const syncImportRoute = ({
  state,
  route,
  ctx,
  workspaceId,
}: {
  readonly state: Wizard;
  readonly route: SettingsRoute;
  readonly ctx: PageContext;
  readonly workspaceId: WorkspaceId | undefined;
}): ImportReturn => {
  if (route.section !== "importData" || !canOpenImport(ctx) || workspaceId === undefined) {
    return { model: state };
  }
  if (route.session === undefined) {
    return syncChooseRoute(state, ctx, workspaceId);
  }
  return syncSessionRoute(state, route.session, route.issue ?? null, ctx, workspaceId);
};

const syncChooseRoute = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag === "Upload" || state._tag === "Lossy" || state._tag === "Preview") {
    return { model: state };
  }
  const existing = state._tag === "Choose" ? state.sessions : [];
  return {
    model: {
      ...initialChoose(existing),
      sessionsLoading: true,
      sessionsError: null,
    },
    commands: [listSessionsCommand({ workspaceId, ctx })],
  };
};

const syncSessionRoute = (
  state: Wizard,
  sessionId: string,
  issueId: string | null,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag === "Session" && state.sessionId === sessionId) {
    const nextDraft = issueId === null ? null : ensureDraft(state, issueId);
    const updated: SessionWizard = {
      ...state,
      activeIssueId: issueId,
      draft: nextDraft,
      confirmingAbandon: false,
      actionError: issueId === state.activeIssueId ? state.actionError : null,
    };
    if (state.session === null && !state.loading) {
      return {
        model: { ...updated, loading: true, loadError: null },
        commands: [
          getSessionCommand({
            workspaceId,
            sessionId,
            locale: ctx.locale,
            source: "load",
          }),
        ],
      };
    }
    return { model: updated };
  }
  return {
    model: initialSessionState({ sessionId, activeIssueId: issueId }),
    commands: [
      getSessionCommand({
        workspaceId,
        sessionId,
        locale: ctx.locale,
        source: "load",
        legacyKeys: legacyRecoverySlotKeys({ ctx, workspaceId }),
      }),
    ],
  };
};

// --- Choose, Upload, Preview & Start handlers ---------------------------------------------------

const chooseHandlers = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  "SessionsLoaded" | "SessionsFailed" | "ReloadSessions" | "OpenSession" | "Choose"
> => ({
  SessionsLoaded: ({ sessions }) =>
    state._tag === "Choose"
      ? { model: { ...state, sessions, sessionsLoading: false, sessionsError: null } }
      : { model: state },
  SessionsFailed: ({ error }) =>
    state._tag === "Choose"
      ? { model: { ...state, sessionsLoading: false, sessionsError: error } }
      : { model: state },
  ReloadSessions: () =>
    state._tag === "Choose"
      ? {
          model: { ...state, sessionsLoading: true, sessionsError: null },
          commands: [listSessionsCommand({ workspaceId, ctx })],
        }
      : { model: state },
  OpenSession: ({ sessionId }) => ({
    model: initialSessionState({ sessionId }),
    commands: [
      getSessionCommand({
        workspaceId,
        sessionId,
        locale: ctx.locale,
        source: "load",
      }),
    ],
    outMessage: navigateIfWs(ctx, (ws) => importSessionHref({ ws, session: sessionId })),
  }),
  Choose: ({ provider }) =>
    state._tag === "Choose" ? { model: upload(provider) } : { model: state },
});

const uploadHandlers = (
  state: Wizard,
  workspaceId: WorkspaceId,
): Pick<Handlers, "AddFiles" | "RemoveFile" | "Inspect" | "Inspected" | "InspectFailed"> => ({
  AddFiles: ({ files }) => {
    if (state._tag !== "Upload" || state.phase !== "idle" || files.length === 0) {
      return { model: state };
    }
    return { model: upload(state.provider, [...state.files, ...files], state.picker + 1) };
  },
  RemoveFile: ({ index }) =>
    state._tag === "Upload" && state.phase === "idle"
      ? {
          model: upload(
            state.provider,
            Arr.filter(state.files, (_, i) => i !== index),
            state.picker,
          ),
        }
      : { model: state },
  Inspect: () => {
    if (
      state._tag !== "Upload" ||
      state.phase !== "idle" ||
      !Arr.isReadonlyArrayNonEmpty(state.files)
    ) {
      return { model: state };
    }
    return {
      model: { ...state, phase: "inspecting", failure: null },
      commands: [
        inspectFilesCommand({
          workspaceId,
          provider: state.provider,
          files: state.files,
        }),
      ],
    };
  },
  Inspected: ({ inspection }) => {
    if (state._tag !== "Upload" || state.phase !== "inspecting") return { model: state };
    const review = {
      provider: state.provider,
      files: state.files,
      picker: state.picker,
      inspection,
      include: defaultSelection(inspection),
    };
    return {
      model:
        inspection.lossyWarnings.length > 0
          ? { _tag: "Lossy", ...review }
          : {
              _tag: "Preview",
              ...review,
              details: "closed",
              starting: false,
              requestKey: null,
              startError: null,
            },
    };
  },
  InspectFailed: ({ failure }) =>
    state._tag === "Upload" && state.phase === "inspecting"
      ? { model: { ...state, phase: "idle", failure } }
      : { model: state },
});

const previewHandlers = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  | "Back"
  | "ReplaceLossy"
  | "AcceptLossy"
  | "SetDetails"
  | "Include"
  | "StartSession"
  | "SessionStarted"
  | "SessionStartFailed"
> => ({
  Back: () => {
    if (state._tag === "Lossy") return { model: upload(state.provider, state.files, state.picker) };
    if (state._tag === "Preview") {
      return state.starting
        ? { model: state }
        : { model: upload(state.provider, state.files, state.picker) };
    }
    if (state._tag === "Upload" && state.phase === "idle") {
      return {
        model: { ...initialChoose(), sessionsLoading: true },
        commands: [listSessionsCommand({ workspaceId, ctx })],
      };
    }
    return { model: state };
  },
  ReplaceLossy: () => {
    if (state._tag !== "Lossy") return { model: state };
    const { detectedFiles } = state.inspection;
    const remaining = Arr.filter(state.files, (_, index) => detectedFiles[index]?.lossy !== true);
    return { model: upload(state.provider, remaining, state.picker) };
  },
  AcceptLossy: () =>
    state._tag === "Lossy" && hasImportSelection(state.include)
      ? {
          model: {
            ...state,
            _tag: "Preview",
            details: "closed",
            starting: false,
            requestKey: null,
            startError: null,
          },
        }
      : { model: state },
  SetDetails: ({ details }) =>
    state._tag === "Preview" ? { model: { ...state, details } } : { model: state },
  Include: ({ category }) =>
    state._tag === "Preview" && !state.starting
      ? {
          model: {
            ...state,
            include: toggleImportCategory(state.include, category),
            requestKey: null,
            startError: null,
          },
        }
      : { model: state },
  StartSession: () => {
    if (
      state._tag !== "Preview" ||
      state.starting ||
      !hasImportSelection(state.include) ||
      !Arr.isReadonlyArrayNonEmpty(state.files)
    ) {
      return { model: state };
    }
    return {
      model: { ...state, starting: true, startError: null },
      commands: [
        startSessionCommand({
          workspaceId,
          provider: state.provider,
          files: state.files,
          include: state.include,
          requestKey: state.requestKey,
          locale: ctx.locale,
        }),
      ],
    };
  },
  SessionStarted: ({ session }) => {
    if (state._tag !== "Preview" || !state.starting) return { model: state };
    return {
      model: initialSessionState({ sessionId: session.id, session, loading: false }),
      outMessage: navigateIfWs(ctx, (ws) => importSessionHref({ ws, session: session.id })),
    };
  },
  SessionStartFailed: ({ requestKey, error }) =>
    state._tag === "Preview" && state.starting
      ? {
          model: {
            ...state,
            starting: false,
            requestKey,
            startError: error,
          },
        }
      : { model: state },
});

// --- Session lifecycle, polling & abandon handlers ----------------------------------------------

const sessionLifecycleHandlers = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  | "SessionLoaded"
  | "SessionLoadFailed"
  | "PollTick"
  | "RefetchSession"
  | "OnlineChanged"
  | "SessionAcknowledged"
  | "BackToImports"
  | "ToggleDetails"
  | "CopyReference"
  | "CopiedReference"
  | "ToggleNotImported"
> => ({
  SessionLoaded: ({ sessionId, session, source }) =>
    state._tag === "Session" && state.sessionId === sessionId
      ? handleSessionLoaded(state, session, source, ctx, workspaceId)
      : { model: state },
  SessionLoadFailed: ({ sessionId, error, source }) =>
    state._tag === "Session" && state.sessionId === sessionId
      ? handleSessionLoadFailed(state, error, source)
      : { model: state },
  PollTick: ({ sessionId }) => handlePollTick(state, sessionId, ctx, workspaceId),
  RefetchSession: () => handleRefetchSession(state, ctx, workspaceId),
  OnlineChanged: ({ online }) => handleOnlineChanged(state, online, ctx, workspaceId),
  SessionAcknowledged: ({ sessionId }) =>
    state._tag === "Session" && state.sessionId === sessionId
      ? { model: { ...state, acknowledged: true } }
      : { model: state },
  BackToImports: () => ({
    model: { ...initialChoose(), sessionsLoading: true },
    commands: [listSessionsCommand({ workspaceId, ctx })],
    outMessage: navigateIfWs(ctx, importHref),
  }),
  ToggleDetails: () =>
    state._tag === "Session"
      ? { model: { ...state, detailsOpen: !state.detailsOpen } }
      : { model: state },
  CopyReference: ({ reference }) =>
    state._tag === "Session"
      ? {
          model: { ...state, copyFeedback: "idle" },
          commands: [copyReferenceCommand(reference)],
        }
      : { model: state },
  CopiedReference: ({ copied }) =>
    state._tag === "Session"
      ? { model: { ...state, copyFeedback: copied ? "copied" : "failed" } }
      : { model: state },
  ToggleNotImported: () =>
    state._tag === "Session"
      ? { model: { ...state, notImportedExpanded: !state.notImportedExpanded } }
      : { model: state },
});

const handlePollTick = (
  state: Wizard,
  sessionId: string,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag !== "Session" || state.sessionId !== sessionId) return { model: state };
  if (!canPollSession(state)) return { model: state };
  return {
    model: state,
    commands: [getSessionCommand({ workspaceId, sessionId, locale: ctx.locale, source: "poll" })],
  };
};

const canPollSession = (state: SessionWizard): boolean => {
  if (!state.online || state.loading || state.mutating || state.refetching) return false;
  return state.session !== null && !isImportSessionClosed(state.session.state);
};

const handleRefetchSession = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag !== "Session" || state.refetching || state.mutating) return { model: state };
  const source: LoadSource = state.session === null ? "load" : "refetch";
  const model: SessionWizard =
    source === "load"
      ? { ...state, loading: true, loadError: null }
      : { ...state, refetching: true };
  return {
    model,
    commands: [
      getSessionCommand({ workspaceId, sessionId: state.sessionId, locale: ctx.locale, source }),
    ],
  };
};

const handleOnlineChanged = (
  state: Wizard,
  online: boolean,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag !== "Session") return { model: state };
  const shouldRefresh =
    online &&
    state.session !== null &&
    !isImportSessionClosed(state.session.state) &&
    !state.mutating &&
    !state.refetching;
  if (!shouldRefresh) return { model: { ...state, online } };
  const source: LoadSource = state.needsRefetch ? "refetch" : "poll";
  return {
    model: { ...state, online, refetching: state.needsRefetch },
    commands: [
      getSessionCommand({ workspaceId, sessionId: state.sessionId, locale: ctx.locale, source }),
    ],
  };
};

const handleSessionLoaded = (
  state: SessionWizard,
  session: ImportSessionView,
  source: LoadSource,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  // A slow poll can answer after a decision has already moved the session on.
  if (state.session !== null && session.revision < state.session.revision) return { model: state };
  const dropIssue = shouldDropActiveIssue(state, session);
  const shouldAck = session.state === "expired" && !state.acknowledged;
  const nextModel: SessionWizard = {
    ...state,
    session,
    loading: false,
    loadError: null,
    refetching: false,
    needsRefetch: false,
    idlePolls: nextIdlePolls(state, session, source),
    resumedItem: nextResumedItem(state.session, session, state.resumedItem),
    acknowledged: state.acknowledged || shouldAck,
    confirmingAbandon: isImportSessionClosed(session.state) ? false : state.confirmingAbandon,
    activeIssueId: dropIssue ? null : state.activeIssueId,
    draft: dropIssue ? null : state.draft,
    actionError: shouldKeepConflictNotice(state, source, dropIssue) ? state.actionError : null,
  };
  const commands = shouldAck
    ? [acknowledgeSessionCommand({ workspaceId, sessionId: session.id })]
    : [];
  const outMessage = dropIssue
    ? navigateIfWs(ctx, (ws) => importSessionHref({ ws, session: session.id }), true)
    : undefined;
  return { model: nextModel, commands, outMessage };
};

const nextIdlePolls = (
  state: SessionWizard,
  session: ImportSessionView,
  source: LoadSource,
): number => {
  if (sessionChanged(state.session, session)) return 0;
  if (source === "poll") return Math.min(state.idlePolls + 1, 4);
  return state.idlePolls;
};

const shouldDropActiveIssue = (state: SessionWizard, session: ImportSessionView): boolean => {
  if (state.activeIssueId === null) return false;
  if (session.state !== "review") return true;
  return findImportIssue({ session, issueId: state.activeIssueId }) === null;
};

const shouldKeepConflictNotice = (
  state: SessionWizard,
  source: LoadSource,
  dropIssue: boolean,
): boolean => {
  if (source !== "refetch" || dropIssue || state.actionError === null) return false;
  return (
    state.actionError.kind === "stale_revision" ||
    state.actionError.kind === "payment_split_changed"
  );
};

const nextResumedItem = (
  prev: ImportSessionView | null,
  next: ImportSessionView,
  current: SessionWizard["resumedItem"],
): SessionWizard["resumedItem"] => {
  if (prev?.state === "checking" && prev.checking !== null && next.state === "running") {
    return prev.checking.item;
  }
  return next.state === "running" ? current : null;
};

const sessionChanged = (prev: ImportSessionView | null, next: ImportSessionView): boolean =>
  prev === null ||
  prev.revision !== next.revision ||
  prev.state !== next.state ||
  prev.settled !== next.settled ||
  prev.issues !== next.issues;

const handleSessionLoadFailed = (
  state: SessionWizard,
  error: SessionError,
  source: LoadSource,
): ImportReturn => {
  if (source === "poll") {
    return {
      model: error.kind === "offline" ? { ...state, online: false } : state,
    };
  }
  if (source === "refetch") {
    return {
      model: {
        ...state,
        refetching: false,
        needsRefetch: true,
        actionError: { ...error, shouldReload: true },
      },
    };
  }
  return {
    model: {
      ...state,
      loading: false,
      loadError: error,
    },
  };
};

const isConflictReloadKind = (kind: SessionError["kind"]): boolean =>
  kind === "stale_revision" || kind === "payment_split_changed" || kind === "permission_lost";

const handleSessionActionFailed = (
  state: SessionWizard,
  _action: SessionActionKind,
  error: SessionError,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  const reloadLabel = importSessionCopy(ctx.locale).errors.reloadImport;
  const errorWithReload: SessionError = {
    ...error,
    shouldReload: true,
    reloadLabel: error.reloadLabel ?? reloadLabel,
  };
  if (isConflictReloadKind(error.kind)) {
    return {
      model: {
        ...state,
        mutating: false,
        refetching: true,
        needsRefetch: true,
        actionError: errorWithReload,
      },
      commands: [
        getSessionCommand({
          workspaceId,
          sessionId: state.sessionId,
          locale: ctx.locale,
          source: "refetch",
        }),
      ],
    };
  }
  return {
    model: {
      ...state,
      mutating: false,
      refetching: false,
      needsRefetch: true,
      actionError: errorWithReload,
    },
  };
};

const abandonHandlers = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  "OpenAbandon" | "CancelAbandon" | "ConfirmAbandon" | "SessionAbandoned" | "SessionActionFailed"
> => ({
  OpenAbandon: () =>
    state._tag === "Session" && state.session !== null
      ? {
          model: {
            ...state,
            confirmingAbandon: true,
            activeIssueId: null,
            draft: null,
            actionError: null,
          },
        }
      : { model: state },
  CancelAbandon: () =>
    state._tag === "Session"
      ? { model: { ...state, confirmingAbandon: false, actionError: null } }
      : { model: state },
  ConfirmAbandon: () => {
    if (
      state._tag !== "Session" ||
      state.session === null ||
      state.mutating ||
      state.needsRefetch
    ) {
      return { model: state };
    }
    return {
      model: { ...state, mutating: true, actionError: null },
      commands: [
        abandonSessionCommand({
          workspaceId,
          sessionId: state.sessionId,
          revision: state.session.revision,
          locale: ctx.locale,
        }),
      ],
    };
  },
  SessionAbandoned: ({ sessionId, session }) =>
    state._tag === "Session" && state.sessionId === sessionId
      ? {
          model: {
            ...state,
            session,
            mutating: false,
            refetching: false,
            needsRefetch: false,
            actionError: null,
            confirmingAbandon: false,
            activeIssueId: null,
            draft: null,
            idlePolls: 0,
            resumedItem: null,
          },
          outMessage:
            state.activeIssueId !== null
              ? navigateIfWs(ctx, (ws) => importSessionHref({ ws, session: session.id }), true)
              : undefined,
        }
      : { model: state },
  SessionActionFailed: ({ sessionId, action, error }) =>
    state._tag === "Session" && state.sessionId === sessionId
      ? handleSessionActionFailed(state, action, error, ctx, workspaceId)
      : { model: state },
});

// --- Issue interaction & resolution handlers ----------------------------------------------------

const draftCheckResolution = (
  issue: ImportSessionIssue,
  draft: IssueDraft,
  value: string,
  locale: PageContext["locale"],
): ImportResolution | null => {
  if (issue._tag === "SavedWithDifferentNumber" && draft.savedNumberEditing) {
    const taken = issue.holder !== null ? [issue.holder.number] : [];
    const check = validateImportFieldValue({
      field: "number",
      value,
      locale,
      currentValue: issue.saved.number,
      takenValues: taken,
    });
    return check.valid
      ? buildChangeSavedNumberResolution({ issue, number: check.normalized })
      : null;
  }
  if (issue._tag === "NumberTaken" && draft.editingInvoiceNumber) {
    const check = validateImportFieldValue({
      field: "number",
      value,
      locale,
      currentValue: issue.imported.number,
      takenValues: [issue.existing.number],
    });
    return check.valid
      ? buildEditFieldResolution({ key: issue.item.key, field: "number", value: check.normalized })
      : null;
  }
  if (issue._tag === "InvalidField") {
    const check = validateImportFieldValue({ field: issue.field, value, locale });
    return check.valid
      ? buildEditFieldResolution({
          key: issue.item.key,
          field: issue.field,
          value: check.normalized,
        })
      : null;
  }
  return null;
};

const updateDraft = (
  state: Wizard,
  updater: (draft: IssueDraft, session: SessionWizard) => IssueDraft,
): ImportReturn => {
  if (state._tag !== "Session" || state.activeIssueId === null) return { model: state };
  const draft = ensureDraft(state, state.activeIssueId);
  return {
    model: {
      ...state,
      draft: updater(draft, state),
      actionError: state.needsRefetch ? state.actionError : null,
    },
  };
};

const handleChangeDraftText = (
  state: Wizard,
  value: string,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag !== "Session" || state.activeIssueId === null) return { model: state };
  const draft = ensureDraft(state, state.activeIssueId);
  const issue = currentIssue(state);
  const checkRes = issue !== null ? draftCheckResolution(issue, draft, value, ctx.locale) : null;
  const nextSeq = draft.checkSeq + 1;
  const nextDraft: IssueDraft = {
    ...draft,
    textValue: value,
    textDirty: true,
    checkSeq: nextSeq,
    checking: checkRes !== null,
    checkResults: [],
  };
  return {
    model: {
      ...state,
      draft: nextDraft,
      actionError: state.needsRefetch ? state.actionError : null,
    },
    commands:
      checkRes !== null
        ? [
            checkSessionCommand({
              workspaceId,
              sessionId: state.sessionId,
              issueId: state.activeIssueId,
              seq: nextSeq,
              resolutions: [checkRes],
            }),
          ]
        : [],
  };
};

const handleOpenBulkPreview = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag !== "Session" || state.activeIssueId === null) return { model: state };
  const issue = currentIssue(state);
  if (issue === null || issue._tag !== "InvalidField") return { model: state };
  const draft = ensureDraft(state, state.activeIssueId);
  const rawValue = draft.textDirty ? draft.textValue : (issue.sourceValue ?? "");
  const validation = validateImportFieldValue({
    field: issue.field,
    value: rawValue,
    locale: ctx.locale,
  });
  if (!validation.valid) return { model: state };
  const selected = initBulkSelection(issue);
  const resolutions = buildBulkEditResolutions({
    keys: selected,
    field: issue.field,
    value: validation.normalized,
  });
  const nextSeq = draft.checkSeq + 1;
  return {
    model: {
      ...state,
      draft: {
        ...draft,
        bulkPreview: true,
        bulkSelectedKeys: selected,
        checkSeq: nextSeq,
        checking: resolutions.length > 0,
        checkResults: [],
      },
      actionError: null,
    },
    commands: Arr.isReadonlyArrayNonEmpty(resolutions)
      ? [
          checkSessionCommand({
            workspaceId,
            sessionId: state.sessionId,
            issueId: state.activeIssueId,
            seq: nextSeq,
            resolutions,
          }),
        ]
      : [],
  };
};

const targetFileIdOf = (issue: ImportSessionIssue | null, draft: IssueDraft): string | null => {
  if (issue?._tag === "UnreadableFile") return issue.fileId;
  if (draft.replaceFileId !== null) return draft.replaceFileId;
  return issue?._tag === "Unsupported" ? issue.fileId : null;
};

const handleChooseReplacementFile = (
  state: Wizard,
  file: File,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag !== "Session" || state.session === null || state.activeIssueId === null) {
    return { model: state };
  }
  const draft = ensureDraft(state, state.activeIssueId);
  const fileId = targetFileIdOf(currentIssue(state), draft);
  if (fileId === null) return { model: state };
  return {
    model: {
      ...state,
      draft: {
        ...draft,
        replaceFileId: fileId,
        replaceFile: file,
        replaceFilePicker: draft.replaceFilePicker + 1,
        replacePreviewing: true,
        replacePreview: null,
        expandedPreviewGroups: [],
      },
      actionError: null,
    },
    commands: [
      previewSessionFileCommand({
        workspaceId,
        sessionId: state.sessionId,
        fileId,
        issueId: state.activeIssueId,
        revision: state.session.revision,
        file,
        locale: ctx.locale,
      }),
    ],
  };
};

const handleConfirmReplaceFile = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (
    state._tag !== "Session" ||
    state.session === null ||
    state.activeIssueId === null ||
    state.mutating ||
    state.needsRefetch ||
    state.draft === null ||
    state.draft.replaceFile === null
  ) {
    return { model: state };
  }
  const fileId = targetFileIdOf(currentIssue(state), state.draft);
  if (fileId === null) return { model: state };
  return {
    model: { ...state, mutating: true, actionError: null },
    commands: [
      replaceSessionFileCommand({
        workspaceId,
        sessionId: state.sessionId,
        fileId,
        revision: state.session.revision,
        file: state.draft.replaceFile,
        locale: ctx.locale,
      }),
    ],
  };
};

const issueNavHandlers = (
  state: Wizard,
  ctx: PageContext,
): Pick<
  Handlers,
  | "OpenIssue"
  | "CloseIssue"
  | "ToggleCompareLines"
  | "ToggleEditInvoiceNumber"
  | "ToggleSavedNumberEdit"
  | "ExpandPossibleDuplicate"
  | "SelectPaymentChoice"
  | "CloseBulkPreview"
  | "ToggleBulkKey"
  | "OpenUnsupportedFileReplace"
  | "TogglePreviewGroup"
> => ({
  OpenIssue: ({ issueId }) =>
    state._tag === "Session" && state.session !== null
      ? {
          model: {
            ...state,
            confirmingAbandon: false,
            activeIssueId: issueId,
            draft: ensureDraft(state, issueId),
            actionError: null,
          },
          outMessage: navigateIfWs(ctx, (ws) =>
            importIssueHref({ ws, session: state.sessionId, issue: issueId }),
          ),
        }
      : { model: state },
  CloseIssue: () =>
    state._tag === "Session"
      ? {
          model: {
            ...state,
            activeIssueId: null,
            draft: null,
            confirmingAbandon: false,
            actionError: null,
          },
          outMessage: navigateIfWs(ctx, (ws) =>
            importSessionHref({ ws, session: state.sessionId }),
          ),
        }
      : { model: state },
  ToggleCompareLines: () =>
    updateDraft(state, (draft) => ({ ...draft, linesExpanded: !draft.linesExpanded })),
  ToggleEditInvoiceNumber: ({ open }) =>
    updateDraft(state, (draft) => ({
      ...draft,
      editingInvoiceNumber: open,
      checkResults: open ? draft.checkResults : [],
      checking: false,
    })),
  ToggleSavedNumberEdit: ({ open }) =>
    updateDraft(state, (draft) => ({
      ...draft,
      savedNumberEditing: open,
      checkResults: open ? draft.checkResults : [],
      checking: false,
    })),
  ExpandPossibleDuplicate: () =>
    updateDraft(state, (draft) => ({ ...draft, reviewDuplicateExpanded: true })),
  SelectPaymentChoice: ({ choice }) =>
    updateDraft(state, (draft) => ({ ...draft, paymentChoice: choice })),
  CloseBulkPreview: () => updateDraft(state, (draft) => ({ ...draft, bulkPreview: false })),
  ToggleBulkKey: ({ key }) =>
    updateDraft(state, (draft) => ({
      ...draft,
      bulkSelectedKeys: toggleBulkSelection({ selected: draft.bulkSelectedKeys, key }),
    })),
  OpenUnsupportedFileReplace: ({ fileId }) =>
    updateDraft(state, (draft) => ({
      ...draft,
      replaceFileId: fileId,
      replaceFile: null,
      replacePreview: null,
      replacePreviewing: false,
      expandedPreviewGroups: [],
    })),
  TogglePreviewGroup: ({ kind }) =>
    updateDraft(state, (draft) => ({
      ...draft,
      expandedPreviewGroups: Arr.contains(draft.expandedPreviewGroups, kind)
        ? Arr.filter(draft.expandedPreviewGroups, (g) => g !== kind)
        : [...draft.expandedPreviewGroups, kind],
    })),
});

const issueActionHandlers = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  | "ChangeDraftText"
  | "CheckFinished"
  | "CheckFailed"
  | "OpenBulkPreview"
  | "ChooseReplacementFile"
  | "FilePreviewLoaded"
  | "FilePreviewFailed"
  | "ConfirmReplaceFile"
  | "SubmitResolutions"
  | "SessionResolved"
> => ({
  ChangeDraftText: ({ value }) => handleChangeDraftText(state, value, ctx, workspaceId),
  CheckFinished: ({ sessionId, issueId, seq, results }) =>
    handleCheckFinished(state, sessionId, issueId, seq, results),
  CheckFailed: ({ sessionId, issueId, seq }) => handleCheckFailed(state, sessionId, issueId, seq),
  OpenBulkPreview: () => handleOpenBulkPreview(state, ctx, workspaceId),
  ChooseReplacementFile: ({ file }) => handleChooseReplacementFile(state, file, ctx, workspaceId),
  FilePreviewLoaded: ({ sessionId, issueId, preview }) =>
    handleFilePreviewLoaded(state, sessionId, issueId, preview),
  FilePreviewFailed: ({ sessionId, issueId, error }) =>
    handleFilePreviewFailed(state, sessionId, issueId, error),
  ConfirmReplaceFile: () => handleConfirmReplaceFile(state, ctx, workspaceId),
  SubmitResolutions: ({ action, resolutions }) =>
    handleSubmitResolutions(state, action, resolutions, ctx, workspaceId),
  SessionResolved: ({ sessionId, session }) =>
    handleSessionResolved(state, sessionId, session, ctx),
});

const matchesDraft = (state: Wizard, sessionId: string, issueId: string): state is SessionWizard =>
  state._tag === "Session" &&
  state.sessionId === sessionId &&
  state.draft !== null &&
  state.draft.issueId === issueId;

const handleCheckFinished = (
  state: Wizard,
  sessionId: string,
  issueId: string,
  seq: number,
  results: IssueDraft["checkResults"],
): ImportReturn => {
  if (
    !matchesDraft(state, sessionId, issueId) ||
    state.draft === null ||
    state.draft.checkSeq !== seq
  ) {
    return { model: state };
  }
  return { model: { ...state, draft: { ...state.draft, checking: false, checkResults: results } } };
};

const handleCheckFailed = (
  state: Wizard,
  sessionId: string,
  issueId: string,
  seq: number,
): ImportReturn => {
  if (
    !matchesDraft(state, sessionId, issueId) ||
    state.draft === null ||
    state.draft.checkSeq !== seq
  ) {
    return { model: state };
  }
  return { model: { ...state, draft: { ...state.draft, checking: false } } };
};

const handleFilePreviewLoaded = (
  state: Wizard,
  sessionId: string,
  issueId: string,
  preview: IssueDraft["replacePreview"],
): ImportReturn => {
  if (!matchesDraft(state, sessionId, issueId) || state.draft === null) return { model: state };
  return {
    model: {
      ...state,
      draft: { ...state.draft, replacePreviewing: false, replacePreview: preview },
    },
  };
};

const handleFilePreviewFailed = (
  state: Wizard,
  sessionId: string,
  issueId: string,
  error: SessionError,
): ImportReturn => {
  if (!matchesDraft(state, sessionId, issueId) || state.draft === null) return { model: state };
  return {
    model: {
      ...state,
      draft: { ...state.draft, replacePreviewing: false },
      actionError: error,
    },
  };
};

const handleSubmitResolutions = (
  state: Wizard,
  action: "resolve" | "use_existing",
  resolutions: ReadonlyArray<ImportResolution>,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): ImportReturn => {
  if (state._tag !== "Session" || state.session === null) return { model: state };
  if (state.mutating || state.needsRefetch || !Arr.isReadonlyArrayNonEmpty(resolutions)) {
    return { model: state };
  }
  return {
    model: { ...state, mutating: true, actionError: null },
    commands: [
      resolveSessionCommand({
        workspaceId,
        sessionId: state.sessionId,
        revision: state.session.revision,
        resolutions,
        action,
        locale: ctx.locale,
      }),
    ],
  };
};

const handleSessionResolved = (
  state: Wizard,
  sessionId: string,
  session: ImportSessionView,
  ctx: PageContext,
): ImportReturn => {
  if (state._tag !== "Session" || state.sessionId !== sessionId) return { model: state };
  return {
    model: {
      ...state,
      session,
      mutating: false,
      refetching: false,
      needsRefetch: false,
      actionError: null,
      confirmingAbandon: false,
      activeIssueId: null,
      draft: null,
      idlePolls: 0,
      resumedItem: nextResumedItem(state.session, session, state.resumedItem),
    },
    outMessage:
      state.activeIssueId !== null
        ? navigateIfWs(ctx, (ws) => importSessionHref({ ws, session: session.id }), true)
        : undefined,
  };
};

const updateImportImpl = (
  state: Wizard,
  message: ImportMessage,
  ctx: PageContext,
  workspaceId: WorkspaceId | undefined,
): ImportReturn => {
  if (!canOpenImport(ctx) || workspaceId === undefined) return { model: state };
  return ImportMessage.match(message, {
    ...chooseHandlers(state, ctx, workspaceId),
    ...uploadHandlers(state, workspaceId),
    ...previewHandlers(state, ctx, workspaceId),
    ...sessionLifecycleHandlers(state, ctx, workspaceId),
    ...abandonHandlers(state, ctx, workspaceId),
    ...issueNavHandlers(state, ctx),
    ...issueActionHandlers(state, ctx, workspaceId),
  });
};

export const updateImport: {
  (
    message: ImportMessage,
    ctx: PageContext,
    workspaceId: WorkspaceId | undefined,
  ): (state: Wizard) => ImportReturn;
  (
    state: Wizard,
    message: ImportMessage,
    ctx: PageContext,
    workspaceId: WorkspaceId | undefined,
  ): ImportReturn;
} = Fn.dual(4, updateImportImpl);
