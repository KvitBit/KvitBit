/**
 * Workspace Settings -> Bank Accounts -> Bank Mail Feed (ADR-0015).
 * Owners and admins can enable/disable automatic payment detection per bank account, copy or rotate
 * the receiving address, allow verified forwarded emails, and inspect the 14-day inbound log.
 */
import type {
  BankAccountId,
  BankMailFeedView,
  UpdateBankMailFeedInput,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  Autosave,
  type AutosaveStep,
  areAllowedSendersValid,
  type BankMailFeedDraft,
  canAutosaveFeedDraft,
  diffFeedPatch,
  formatAllowedSenders,
  isOlderFeedRevision,
  mergeFeedWithDraft,
  parseAllowedSenders,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { type Failure, queuedWrite, request } from "../../app/api";
import { autosaveCommands, autosaveFailure, autosaveGate } from "../../app/autosave";
import { writeClipboard } from "../../app/browser";
import { apiCommand as cmd, type PageCommand } from "../../app/commands";
import { translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import type { MessageHandlers, PageContext, PageReturn } from "../../app/page";
import type { PendingEdit } from "../../app/pending";
import * as Remote from "../../app/remote";
import { sCopy } from "./copy";
import { canEditSettings, Message, type Model, type SettingsSection } from "./state";

export { formatAllowedSenders, parseAllowedSenders } from "@kvitbit/ui-port/view-models";

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;
type Panel = Model["bankMailFeedPanel"];
type DetachedSave = Panel["detachedSaves"][number];
type Start = <A>(
  remote: Remote.Remote<A>,
  enabled: boolean,
  load: (id: WorkspaceId, seq: number) => PageCommand<Message>,
) => Remote.Remote<A>;

export const initialBankMailFeedPanel: Panel = {
  selectedAccountId: null,
  enabled: false,
  allowForwarded: false,
  allowedSendersText: "",
  autosave: Autosave.init("debounced"),
  nextDetachedSeq: -1,
  detachedSaves: [],
  rotateDialog: { _tag: "Closed" },
  logsOpen: false,
  logs: Remote.idle,
};

const SAFE_GMAIL_APPROVE_URL =
  /^https:\/\/(?:mail-settings|mail|isolated\.mail)\.google\.com\/mail\/vf-[A-Za-z0-9_%-]+$/;
const EMPTY_TARGET = { _tag: "Kinds", kinds: [] } as const;

/**
 * Strictly validates Gmail forwarding verification links: only `/mail/vf-...` approval links are
 * allowed, never `/mail/uf-...` cancel/unsubscribe links.
 */
export const isSafeGmailApproveUrl = (url: string | null): url is string =>
  url !== null && SAFE_GMAIL_APPROVE_URL.test(url) && !Str.includes("/mail/uf-")(url);

export const findFeedForAccount: {
  (
    bankAccountId: BankAccountId,
  ): (feeds: ReadonlyArray<BankMailFeedView>) => BankMailFeedView | undefined;
  (
    feeds: ReadonlyArray<BankMailFeedView>,
    bankAccountId: BankAccountId,
  ): BankMailFeedView | undefined;
} = Fn.dual(
  2,
  (
    feeds: ReadonlyArray<BankMailFeedView>,
    bankAccountId: BankAccountId,
  ): BankMailFeedView | undefined =>
    Option.getOrUndefined(Arr.findFirst(feeds, (feed) => feed.bankAccountId === bankAccountId)),
);

const panelDraft = (panel: Panel): BankMailFeedDraft => ({
  enabled: panel.enabled,
  allowForwarded: panel.allowForwarded,
  sendersText: panel.allowedSendersText,
});

const confirmedFeedFor = (
  model: Model,
  bankAccountId: BankAccountId | null,
): BankMailFeedView | undefined =>
  bankAccountId === null
    ? undefined
    : findFeedForAccount(Remote.dataOf(model.bankMailFeeds) ?? [], bankAccountId);

export const bankMailFeedPatch = ({
  panel,
  server,
}: {
  readonly panel: Panel;
  readonly server?: BankMailFeedView | undefined;
}): UpdateBankMailFeedInput | null => diffFeedPatch({ draft: panelDraft(panel), server });

/**
 * Feeds for table rendering: overlays detached in-flight close/switch saves and the open panel's
 * non-failed optimistic flags onto the server-confirmed `model.bankMailFeeds` before-image.
 */
export const effectiveBankMailFeeds = (model: Model): ReadonlyArray<BankMailFeedView> => {
  const confirmed = Remote.dataOf(model.bankMailFeeds) ?? [];
  const panel = model.bankMailFeedPanel;
  const overlayPanel =
    panel.selectedAccountId !== null &&
    panel.autosave.status._tag !== "Clean" &&
    panel.autosave.status._tag !== "Failed";
  if (!overlayPanel && panel.detachedSaves.length === 0) return confirmed;
  return Arr.map(confirmed, (feed) => {
    if (overlayPanel && feed.bankAccountId === panel.selectedAccountId) {
      return mergeFeedWithDraft({ server: feed, draft: panel });
    }
    const detached = Option.getOrUndefined(
      Arr.findFirst(panel.detachedSaves, (save) => save.bankAccountId === feed.bankAccountId),
    );
    return detached === undefined
      ? feed
      : mergeFeedWithDraft({ server: feed, draft: detached.draft });
  });
};

// --- Public section entry ------------------------------------------------------------------------

export const BankMailFeedSection = {
  startLoads: ({
    start,
    model,
    section,
    ctx,
  }: {
    readonly start: Start;
    readonly model: Model;
    readonly section: SettingsSection | undefined;
    readonly ctx: PageContext;
  }) => ({
    bankMailFeeds: start(
      model.bankMailFeeds,
      section === "bankAccounts" && canEditSettings(ctx),
      cmdLoadBankMailFeeds,
    ),
  }),
  handlers: (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) => ({
    ...readHandlers(model),
    ...feedConfigHandlers(model, wsId),
    ...feedAddressAndLogHandlers(model, ctx, wsId),
  }),
};

// --- Handler groups ------------------------------------------------------------------------------

function readHandlers(model: Model) {
  return {
    GotBankMailFeeds: ({ seq, items }) => {
      const next = Remote.succeed(model.bankMailFeeds, seq, items);
      if (next === model.bankMailFeeds) return { model };
      const panel = model.bankMailFeedPanel;
      const selectedId = panel.selectedAccountId;
      const selectedFeed = selectedId === null ? undefined : findFeedForAccount(items, selectedId);
      return {
        model: {
          ...model,
          bankMailFeeds: next,
          bankMailFeedPanel:
            selectedFeed !== undefined && panel.autosave.status._tag === "Clean"
              ? syncPanelFromFeed(panel, selectedFeed)
              : panel,
        },
      };
    },
    FailedBankMailFeeds: ({ seq, failure }) => ({
      model: { ...model, bankMailFeeds: Remote.fail(model.bankMailFeeds, seq, failure) },
    }),
    GotBankMailLogs: ({ seq, items }) => ({
      model: {
        ...model,
        bankMailFeedPanel: {
          ...model.bankMailFeedPanel,
          logs: Remote.succeed(model.bankMailFeedPanel.logs, seq, items),
        },
      },
    }),
    FailedBankMailLogs: ({ seq, failure }) => ({
      model: {
        ...model,
        bankMailFeedPanel: {
          ...model.bankMailFeedPanel,
          logs: Remote.fail(model.bankMailFeedPanel.logs, seq, failure),
        },
      },
    }),
  } satisfies Partial<UpdateHandlers>;
}

function feedConfigHandlers(model: Model, wsId: WorkspaceId | undefined) {
  return {
    SelectedBankMailFeed: ({ bankAccountId }) => selectFeed(model, bankAccountId, wsId),
    ClosedBankMailFeed: () => closeFeedPanel(model, wsId),
    ToggledBankMailEnabled: ({ bankAccountId, enabled }) =>
      toggleFeedEnabled(model, bankAccountId, enabled, wsId),
    ToggledBankMailForwarded: ({ checked }) => toggleFeedForwarded(model, checked, wsId),
    ChangedBankMailSenders: ({ value }) => changeFeedSenders(model, value, wsId),
    BlurredBankMailSenders: () => flushFeedAutosave(model, wsId),
    BankMailFeedAutosaveDue: ({ seq }) => dueFeedAutosave(model, seq, wsId),
    ClickedRetryBankMailFeed: () => retryFeedAutosave(model, wsId),
    SavedBankMailFeed: ({ seq, feed }) => applySavedFeed(model, seq, feed, wsId),
    QueuedBankMailFeedSave: ({ bankAccountId, seq, edit }) =>
      queuedFeedSave(model, bankAccountId, seq, edit, wsId),
    FailedBankMailFeedSave: ({ bankAccountId, seq, failure }) =>
      failedFeedSave(model, bankAccountId, seq, failure),
  } satisfies Partial<UpdateHandlers>;
}

function feedAddressAndLogHandlers(model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) {
  const t = translator(ctx.locale);
  const panel = model.bankMailFeedPanel;
  return {
    ClickedCopyBankMailAddress: ({ address }) => ({
      model,
      commands: [cmdCopyText(address, Message.CopiedBankMailAddress())],
    }),
    CopiedBankMailAddress: () => ({
      model,
      outMessage: Intent_.toast(t.t("settings.bankMailFeed.copied"), "info"),
    }),
    ClickedCopyForwardingCode: ({ code }) => ({
      model,
      commands: [cmdCopyText(code, Message.CopiedForwardingCode())],
    }),
    CopiedForwardingCode: () => ({
      model,
      outMessage: Intent_.toast(sCopy(ctx.locale, "mailFeed.codeCopied"), "info"),
    }),
    ClickedAskRotateBankMail: () => ({
      model: { ...model, bankMailFeedPanel: { ...panel, rotateDialog: { _tag: "Confirming" } } },
    }),
    ClickedCancelRotateBankMail: () => ({
      model: { ...model, bankMailFeedPanel: { ...panel, rotateDialog: { _tag: "Closed" } } },
    }),
    ClickedConfirmRotateBankMail: () => {
      if (wsId === undefined || panel.selectedAccountId === null) return { model };
      return {
        model: {
          ...model,
          actionFailure: null,
          bankMailFeedPanel: { ...panel, rotateDialog: { _tag: "Rotating" } },
        },
        commands: [cmdRotateBankMailFeed(wsId, panel.selectedAccountId)],
      };
    },
    RotatedBankMailFeed: ({ feed }) =>
      applyRotatedFeed(model, feed, t.t("settings.bankMailFeed.rotated")),
    ToggledBankMailLogs: () => toggleLogs(model, wsId),
    ClickedRefreshBankMailLogs: () => refreshLogs(model, wsId),
    FailedBankMailAction: ({ failure }) => ({
      model: {
        ...model,
        actionFailure: failure,
        bankMailFeedPanel: { ...panel, rotateDialog: { _tag: "Closed" } },
      },
    }),
  } satisfies Partial<UpdateHandlers>;
}

// --- Commands ------------------------------------------------------------------------------------

function cmdLoadBankMailFeeds(workspaceId: WorkspaceId, seq: number) {
  return cmd(
    Message,
    "Settings.LoadBankMailFeeds",
    request(
      (c) => c.bankMovements.listFeeds({ params: { workspaceId } }),
      (items): Message => Message.GotBankMailFeeds({ seq, items }),
      (failure): Message => Message.FailedBankMailFeeds({ seq, failure }),
    ),
  );
}

function cmdUpdateBankMailFeed(
  workspaceId: WorkspaceId,
  bankAccountId: BankAccountId,
  payload: UpdateBankMailFeedInput,
  seq: number,
) {
  return cmd(
    Message,
    "Settings.UpdateBankMailFeed",
    queuedWrite(
      "bankMovements.updateFeed",
      { workspaceId, bankAccountId, payload },
      {
        confirmed: (feed): Message => Message.SavedBankMailFeed({ seq, feed }),
        queued: (edit): Message => Message.QueuedBankMailFeedSave({ bankAccountId, seq, edit }),
        failed: (failure): Message =>
          Message.FailedBankMailFeedSave({ bankAccountId, seq, failure }),
      },
    ),
  );
}

function cmdRotateBankMailFeed(workspaceId: WorkspaceId, bankAccountId: BankAccountId) {
  return cmd(
    Message,
    "Settings.RotateBankMailFeed",
    request(
      (c) => c.bankMovements.rotateFeed({ params: { workspaceId, bankAccountId } }),
      (feed): Message => Message.RotatedBankMailFeed({ feed }),
      (failure): Message => Message.FailedBankMailAction({ failure }),
    ),
  );
}

function cmdLoadBankMailLogs(workspaceId: WorkspaceId, bankAccountId: BankAccountId, seq: number) {
  return cmd(
    Message,
    "Settings.LoadBankMailLogs",
    request(
      (c) =>
        c.bankMovements.listInboundLogs({
          params: { workspaceId, bankAccountId },
          query: { limit: 50 },
        }),
      (page): Message => Message.GotBankMailLogs({ seq, items: page.items }),
      (failure): Message => Message.FailedBankMailLogs({ seq, failure }),
    ),
  );
}

function cmdCopyText(text: string, reply: Message): PageCommand<Message> {
  return cmd(Message, "Settings.CopyBankMailText", writeClipboard(text).pipe(Effect.as(reply)));
}

// --- Transitions ---------------------------------------------------------------------------------

function upsertConfirmedFeed(
  feeds: Model["bankMailFeeds"],
  incoming: BankMailFeedView,
): Model["bankMailFeeds"] {
  const current = Remote.dataOf(feeds) ?? [];
  const existing = findFeedForAccount(current, incoming.bankAccountId);
  if (existing !== undefined && isOlderFeedRevision({ incoming, current: existing })) {
    return feeds;
  }
  const nextData =
    existing === undefined
      ? [...current, incoming]
      : Arr.map(current, (f) => (f.bankAccountId === incoming.bankAccountId ? incoming : f));
  return { _tag: "Loaded", seq: Remote.seqOf(feeds) + 1, data: nextData };
}

function syncPanelFromFeed(panel: Panel, feed: BankMailFeedView | undefined): Panel {
  return {
    ...panel,
    enabled: feed?.enabled ?? false,
    allowForwarded: feed?.allowForwarded ?? false,
    allowedSendersText: formatAllowedSenders(feed?.allowedSenders ?? []),
    rotateDialog: { _tag: "Closed" },
  };
}

function bankMailFeedGate(model: Model, panel: Panel) {
  const server = confirmedFeedFor(model, panel.selectedAccountId);
  const feedPending = Arr.filter(model.pending, (edit) => edit.kind === "bankMovements.updateFeed");
  return autosaveGate({
    valid: canAutosaveFeedDraft({ draft: panelDraft(panel), server }),
    pending: feedPending,
    target:
      panel.selectedAccountId === null
        ? EMPTY_TARGET
        : { _tag: "Record", id: panel.selectedAccountId },
  });
}

function appendPendingEdit(
  pending: ReadonlyArray<PendingEdit>,
  edit: PendingEdit,
): ReadonlyArray<PendingEdit> {
  return Arr.some(pending, (row) => row.intentId === edit.intentId) ? pending : [...pending, edit];
}

function keepQueuedDetached(save: DetachedSave, pending: ReadonlyArray<PendingEdit>): boolean {
  if (save.queuedIntentId === undefined) return true;
  const intentId = save.queuedIntentId;
  return Arr.some(
    pending,
    (edit) =>
      edit.kind === "bankMovements.updateFeed" &&
      (intentId === "" ? edit.targetId === save.bankAccountId : edit.intentId === intentId),
  );
}

/**
 * Reconciles queued Bank Mail Feed state after an outbox read: drops detached queued overlays
 * whose intents drained, advances the open panel's Autosave machine, and refreshes feeds when
 * a queued edit finishes draining.
 */
export function reconcileBankMailFeedPending({
  model,
  pending,
  wsId,
}: {
  readonly model: Model;
  readonly pending: ReadonlyArray<PendingEdit>;
  readonly wsId: WorkspaceId | undefined;
}): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const detachedSaves = Arr.filter(panel.detachedSaves, (save) =>
    keepQueuedDetached(save, pending),
  );
  const drainedDetached = detachedSaves.length < panel.detachedSaves.length;
  const wasWaiting = panel.autosave.status._tag === "WaitingToSync";
  const withDetached: Model = { ...model, bankMailFeedPanel: { ...panel, detachedSaves } };
  const step =
    panel.selectedAccountId === null
      ? null
      : Autosave.pendingChanged(
          panel.autosave,
          bankMailFeedGate(withDetached, withDetached.bankMailFeedPanel),
        );
  const settled =
    step === null
      ? { model: withDetached, commands: [] }
      : applyFeedAutosaveStep(withDetached, step, wsId);
  const drainedActive =
    wasWaiting && settled.model.bankMailFeedPanel.autosave.status._tag !== "WaitingToSync";
  if (!(drainedDetached || drainedActive) || wsId === undefined) return settled;
  const feeds = Remote.load(settled.model.bankMailFeeds);
  return {
    model: { ...settled.model, bankMailFeeds: feeds },
    commands: [...(settled.commands ?? []), cmdLoadBankMailFeeds(wsId, Remote.seqOf(feeds))],
  };
}

function replaceDetached(
  saves: ReadonlyArray<DetachedSave>,
  entry: DetachedSave,
): ReadonlyArray<DetachedSave> {
  return [...Arr.filter(saves, (s) => s.bankAccountId !== entry.bankAccountId), entry];
}

function removeDetached(
  saves: ReadonlyArray<DetachedSave>,
  bankAccountId: BankAccountId,
  seq: number,
): ReadonlyArray<DetachedSave> {
  return Arr.filter(saves, (s) => !(s.bankAccountId === bankAccountId && s.seq === seq));
}

function reloadedAutosave(autosave: Panel["autosave"]): Panel["autosave"] {
  return { ...Autosave.reloaded(autosave), sessionIntents: [] };
}

function feedWritePatch(
  model: Model,
  panel: Panel,
  accountId: BankAccountId,
  sessionIntents: ReadonlyArray<string>,
): UpdateBankMailFeedInput | null {
  const draft = panelDraft(panel);
  const diff = diffFeedPatch({ draft, server: confirmedFeedFor(model, accountId) });
  return diff ?? (sessionIntents.length > 0 ? diffFeedPatch({ draft, server: undefined }) : null);
}

function findInFlightDetached(
  saves: ReadonlyArray<DetachedSave>,
  bankAccountId: BankAccountId,
  seq: number,
): DetachedSave | undefined {
  return Option.getOrUndefined(
    Arr.findFirst(
      saves,
      (s) => s.bankAccountId === bankAccountId && s.seq === seq && s.queuedIntentId === undefined,
    ),
  );
}

function detachActiveSave(
  model: Model,
  wsId: WorkspaceId | undefined,
): {
  readonly detachedSaves: ReadonlyArray<DetachedSave>;
  readonly commands: ReadonlyArray<PageCommand<Message>>;
} {
  const panel = model.bankMailFeedPanel;
  const accountId = panel.selectedAccountId;
  if (wsId === undefined || accountId === null) {
    return { detachedSaves: panel.detachedSaves, commands: [] };
  }
  const status = panel.autosave.status;
  if (status._tag === "Dirty") {
    const patch = feedWritePatch(model, panel, accountId, panel.autosave.sessionIntents);
    if (patch === null) return { detachedSaves: panel.detachedSaves, commands: [] };
    const entry: DetachedSave = {
      bankAccountId: accountId,
      seq: panel.autosave.seq,
      draft: panelDraft(panel),
      trailing: null,
    };
    return {
      detachedSaves: replaceDetached(panel.detachedSaves, entry),
      commands: [cmdUpdateBankMailFeed(wsId, accountId, patch, panel.autosave.seq)],
    };
  }
  if (status._tag === "Saving") {
    const draft = panelDraft(panel);
    const entry: DetachedSave = {
      bankAccountId: accountId,
      seq: status.seq,
      draft,
      trailing: status.trailing !== "None" ? draft : null,
    };
    return { detachedSaves: replaceDetached(panel.detachedSaves, entry), commands: [] };
  }
  if (status._tag === "WaitingToSync" && status.reason === "Queued") {
    const entry: DetachedSave = {
      bankAccountId: accountId,
      seq: panel.autosave.seq,
      draft: panelDraft(panel),
      trailing: null,
      queuedIntentId: panel.autosave.sessionIntents[0] ?? "",
    };
    return { detachedSaves: replaceDetached(panel.detachedSaves, entry), commands: [] };
  }
  return { detachedSaves: panel.detachedSaves, commands: [] };
}

function applyFeedAutosaveStep(
  model: Model,
  step: AutosaveStep<Failure>,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const accountId = panel.selectedAccountId;
  const next: Model = {
    ...model,
    actionFailure: step.directive._tag === "Write" ? null : model.actionFailure,
    bankMailFeedPanel: { ...panel, autosave: step.state },
  };
  if (wsId === undefined || accountId === null) return { model: next };
  if (step.directive._tag !== "Write") {
    return {
      model: next,
      commands: autosaveCommands(step.directive, {
        timer: "Settings.BankMailFeedAutosave",
        due: (seq) => Message.BankMailFeedAutosaveDue({ seq }),
        write: (seq) => cmdUpdateBankMailFeed(wsId, accountId, {}, seq),
      }),
    };
  }
  const payload = feedWritePatch(model, panel, accountId, step.state.sessionIntents);
  if (payload === null) {
    const settled = Autosave.settle(
      step.state,
      step.directive.seq,
      { _tag: "Confirmed" },
      bankMailFeedGate(next, next.bankMailFeedPanel),
    );
    return { model: { ...next, bankMailFeedPanel: { ...panel, autosave: settled.state } } };
  }
  return {
    model: next,
    commands: autosaveCommands(step.directive, {
      timer: "Settings.BankMailFeedAutosave",
      due: (seq) => Message.BankMailFeedAutosaveDue({ seq }),
      write: (seq) => cmdUpdateBankMailFeed(wsId, accountId, payload, seq),
    }),
  };
}

function reattachPanel(
  panel: Panel,
  confirmed: BankMailFeedView | undefined,
  inFlight: DetachedSave | undefined,
): { readonly panel: Panel; readonly autosave: Panel["autosave"] } {
  const base = syncPanelFromFeed(panel, confirmed);
  if (inFlight === undefined) {
    return { panel: base, autosave: reloadedAutosave(panel.autosave) };
  }
  const source = inFlight.trailing ?? inFlight.draft;
  const nextSeq = Math.max(panel.autosave.seq, inFlight.seq) + 1;
  const restoredPanel: Panel = {
    ...base,
    enabled: source.enabled,
    allowForwarded: source.allowForwarded,
    allowedSendersText: source.sendersText,
  };
  if (inFlight.queuedIntentId !== undefined) {
    return {
      panel: restoredPanel,
      autosave: {
        ...panel.autosave,
        seq: nextSeq,
        status: { _tag: "WaitingToSync", reason: "Queued" },
        sessionIntents: inFlight.queuedIntentId === "" ? [] : [inFlight.queuedIntentId],
      },
    };
  }
  return {
    panel: restoredPanel,
    autosave: {
      ...panel.autosave,
      seq: nextSeq,
      status: {
        _tag: "Saving",
        seq: inFlight.seq,
        trailing: inFlight.trailing !== null ? "Edited" : "None",
      },
      sessionIntents: [],
    },
  };
}

function selectFeed(
  model: Model,
  bankAccountId: BankAccountId,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  if (panel.selectedAccountId === bankAccountId) return { model };
  const detached = detachActiveSave(model, wsId);
  const confirmed = confirmedFeedFor(model, bankAccountId);
  const inFlight = Option.getOrUndefined(
    Arr.findFirst(detached.detachedSaves, (s) => s.bankAccountId === bankAccountId),
  );
  const remainingDetached =
    inFlight === undefined
      ? detached.detachedSaves
      : removeDetached(detached.detachedSaves, inFlight.bankAccountId, inFlight.seq);
  const restored = reattachPanel(panel, confirmed, inFlight);
  const logs = wsId !== undefined ? Remote.load(Remote.idle) : Remote.idle;
  return {
    model: {
      ...model,
      actionFailure: null,
      bankMailFeedPanel: {
        ...restored.panel,
        selectedAccountId: bankAccountId,
        autosave: restored.autosave,
        detachedSaves: remainingDetached,
        logsOpen: true,
        logs,
      },
    },
    commands: [
      ...detached.commands,
      ...(wsId !== undefined ? [cmdLoadBankMailLogs(wsId, bankAccountId, Remote.seqOf(logs))] : []),
    ],
  };
}

export function closeRemovedBankFeedPanel({
  panel,
  bankAccountId,
}: {
  readonly panel: Panel;
  readonly bankAccountId: BankAccountId;
}): Panel {
  const remainingDetached = Arr.filter(
    panel.detachedSaves,
    (save) => save.bankAccountId !== bankAccountId,
  );
  if (panel.selectedAccountId !== bankAccountId) {
    return remainingDetached.length === panel.detachedSaves.length
      ? panel
      : { ...panel, detachedSaves: remainingDetached };
  }
  return {
    ...initialBankMailFeedPanel,
    autosave: reloadedAutosave(panel.autosave),
    nextDetachedSeq: panel.nextDetachedSeq,
    detachedSaves: remainingDetached,
  };
}

function closeFeedPanel(model: Model, wsId: WorkspaceId | undefined): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const detached = detachActiveSave(model, wsId);
  return {
    model: {
      ...model,
      bankMailFeedPanel: {
        ...initialBankMailFeedPanel,
        autosave: reloadedAutosave(panel.autosave),
        nextDetachedSeq: panel.nextDetachedSeq,
        detachedSaves: detached.detachedSaves,
      },
    },
    commands: detached.commands,
  };
}

function toggleFeedEnabled(
  model: Model,
  bankAccountId: BankAccountId,
  enabled: boolean,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  if (wsId === undefined || panel.selectedAccountId !== bankAccountId) return { model };
  const step = Autosave.edit(panel.autosave, "discrete");
  return applyFeedAutosaveStep(
    { ...model, actionFailure: null, bankMailFeedPanel: { ...panel, enabled } },
    step,
    wsId,
  );
}

function toggleFeedForwarded(
  model: Model,
  checked: boolean,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  if (wsId === undefined || panel.selectedAccountId === null) return { model };
  const step = Autosave.edit(panel.autosave, "discrete");
  return applyFeedAutosaveStep(
    { ...model, actionFailure: null, bankMailFeedPanel: { ...panel, allowForwarded: checked } },
    step,
    wsId,
  );
}

function changeFeedSenders(
  model: Model,
  value: string,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  if (wsId === undefined || panel.selectedAccountId === null) return { model };
  const step = Autosave.edit(panel.autosave, "text");
  return applyFeedAutosaveStep(
    { ...model, bankMailFeedPanel: { ...panel, allowedSendersText: value } },
    step,
    wsId,
  );
}

function flushFeedAutosave(
  model: Model,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  if (wsId === undefined || panel.selectedAccountId === null) return { model };
  return applyFeedAutosaveStep(
    model,
    Autosave.flush(panel.autosave, bankMailFeedGate(model, panel)),
    wsId,
  );
}

function dueFeedAutosave(
  model: Model,
  seq: number,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  if (wsId === undefined || panel.selectedAccountId === null) return { model };
  return applyFeedAutosaveStep(
    model,
    Autosave.due(panel.autosave, seq, bankMailFeedGate(model, panel)),
    wsId,
  );
}

function retryFeedAutosave(
  model: Model,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  if (wsId === undefined || panel.selectedAccountId === null) return { model };
  return applyFeedAutosaveStep(
    model,
    Autosave.retry(panel.autosave, bankMailFeedGate(model, panel)),
    wsId,
  );
}

function settleDetachedSave(
  model: Model,
  bankMailFeeds: Model["bankMailFeeds"],
  detached: DetachedSave,
  feed: BankMailFeedView,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const remaining = removeDetached(panel.detachedSaves, detached.bankAccountId, detached.seq);
  const trailing = detached.trailing;
  const nextPatch =
    trailing === null || wsId === undefined
      ? null
      : diffFeedPatch({ draft: trailing, server: feed });
  if (nextPatch === null || trailing === null || wsId === undefined) {
    return {
      model: {
        ...model,
        bankMailFeeds,
        bankMailFeedPanel: { ...panel, detachedSaves: remaining },
      },
    };
  }
  const followUpSeq = panel.nextDetachedSeq;
  const followUp: DetachedSave = {
    bankAccountId: detached.bankAccountId,
    seq: followUpSeq,
    draft: trailing,
    trailing: null,
  };
  return {
    model: {
      ...model,
      bankMailFeeds,
      bankMailFeedPanel: {
        ...panel,
        nextDetachedSeq: followUpSeq - 1,
        detachedSaves: replaceDetached(remaining, followUp),
      },
    },
    commands: [cmdUpdateBankMailFeed(wsId, detached.bankAccountId, nextPatch, followUpSeq)],
  };
}

function applySavedFeed(
  model: Model,
  seq: number,
  feed: BankMailFeedView,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const bankMailFeeds = upsertConfirmedFeed(model.bankMailFeeds, feed);
  const detached = findInFlightDetached(panel.detachedSaves, feed.bankAccountId, seq);
  if (detached !== undefined) {
    return settleDetachedSave(model, bankMailFeeds, detached, feed, wsId);
  }
  const matchesActiveSave =
    panel.selectedAccountId === feed.bankAccountId &&
    panel.autosave.status._tag === "Saving" &&
    panel.autosave.status.seq === seq;
  if (!matchesActiveSave) return { model: { ...model, bankMailFeeds } };
  const updatedModel: Model = { ...model, bankMailFeeds };
  const step = Autosave.settle(
    panel.autosave,
    seq,
    { _tag: "Confirmed" },
    bankMailFeedGate(updatedModel, panel),
  );
  const hasTrailing =
    panel.autosave.status._tag === "Saving" && panel.autosave.status.trailing !== "None";
  const preserveLocal = hasTrailing || step.directive._tag === "Write";
  const nextPanel: Panel = preserveLocal
    ? panel
    : {
        ...panel,
        enabled: feed.enabled,
        allowForwarded: feed.allowForwarded,
        allowedSendersText: areAllowedSendersValid(parseAllowedSenders(panel.allowedSendersText))
          ? formatAllowedSenders(feed.allowedSenders)
          : panel.allowedSendersText,
      };
  return applyFeedAutosaveStep(
    { ...updatedModel, actionFailure: null, bankMailFeedPanel: nextPanel },
    step,
    wsId,
  );
}

function queuedDetachedSave(
  model: Model,
  detached: DetachedSave,
  intentId: string,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const trailing = detached.trailing;
  const nextPatch =
    trailing === null || wsId === undefined
      ? null
      : diffFeedPatch({ draft: trailing, server: undefined });
  if (nextPatch === null || trailing === null || wsId === undefined) {
    const settled: DetachedSave = { ...detached, trailing: null, queuedIntentId: intentId };
    return {
      model: {
        ...model,
        actionFailure: null,
        bankMailFeedPanel: {
          ...panel,
          detachedSaves: replaceDetached(panel.detachedSaves, settled),
        },
      },
    };
  }
  const remaining = removeDetached(panel.detachedSaves, detached.bankAccountId, detached.seq);
  const followUpSeq = panel.nextDetachedSeq;
  const followUp: DetachedSave = {
    bankAccountId: detached.bankAccountId,
    seq: followUpSeq,
    draft: trailing,
    trailing: null,
  };
  return {
    model: {
      ...model,
      actionFailure: null,
      bankMailFeedPanel: {
        ...panel,
        nextDetachedSeq: followUpSeq - 1,
        detachedSaves: replaceDetached(remaining, followUp),
      },
    },
    commands: [cmdUpdateBankMailFeed(wsId, detached.bankAccountId, nextPatch, followUpSeq)],
  };
}

function queuedFeedSave(
  model: Model,
  bankAccountId: BankAccountId,
  seq: number,
  edit: PendingEdit,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const withPending: Model = { ...model, pending: appendPendingEdit(model.pending, edit) };
  const panel = withPending.bankMailFeedPanel;
  const detached = findInFlightDetached(panel.detachedSaves, bankAccountId, seq);
  if (detached !== undefined) {
    return queuedDetachedSave(withPending, detached, edit.intentId, wsId);
  }
  const matchesActive =
    panel.selectedAccountId === bankAccountId &&
    panel.autosave.status._tag === "Saving" &&
    panel.autosave.status.seq === seq;
  if (!matchesActive) return { model: withPending };
  const step = Autosave.settle(
    panel.autosave,
    seq,
    { _tag: "Queued", intentId: edit.intentId },
    bankMailFeedGate(withPending, panel),
  );
  return applyFeedAutosaveStep({ ...withPending, actionFailure: null }, step, wsId);
}

function failedFeedSave(
  model: Model,
  bankAccountId: BankAccountId,
  seq: number,
  failure: Failure,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const detached = findInFlightDetached(panel.detachedSaves, bankAccountId, seq);
  if (detached !== undefined) {
    const remaining = removeDetached(panel.detachedSaves, bankAccountId, seq);
    return {
      model: {
        ...model,
        actionFailure: failure,
        bankMailFeedPanel: { ...panel, detachedSaves: remaining },
      },
    };
  }
  const matchesActive =
    panel.selectedAccountId === bankAccountId &&
    panel.autosave.status._tag === "Saving" &&
    panel.autosave.status.seq === seq;
  if (!matchesActive) return { model };
  const step = Autosave.settle(
    panel.autosave,
    seq,
    autosaveFailure(failure),
    bankMailFeedGate(model, panel),
  );
  return {
    model: {
      ...model,
      actionFailure: failure,
      bankMailFeedPanel: { ...panel, autosave: step.state },
    },
  };
}

function applyRotatedFeed(
  model: Model,
  feed: BankMailFeedView,
  toastText: string,
): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const isSelected = panel.selectedAccountId === feed.bankAccountId;
  const keepLocal =
    isSelected && panel.autosave.status._tag !== "Clean" && panel.autosave.status._tag !== "Saved";
  const nextPanel: Panel =
    !isSelected || keepLocal
      ? { ...panel, rotateDialog: { _tag: "Closed" } }
      : syncPanelFromFeed(panel, feed);
  return {
    model: {
      ...model,
      actionFailure: null,
      bankMailFeeds: upsertConfirmedFeed(model.bankMailFeeds, feed),
      bankMailFeedPanel: nextPanel,
    },
    outMessage: Intent_.toast(toastText, "info"),
  };
}

function toggleLogs(model: Model, wsId: WorkspaceId | undefined): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  const nextOpen = !panel.logsOpen;
  if (!nextOpen || panel.selectedAccountId === null || wsId === undefined) {
    return { model: { ...model, bankMailFeedPanel: { ...panel, logsOpen: nextOpen } } };
  }
  const logs = Remote.load(panel.logs);
  return {
    model: { ...model, bankMailFeedPanel: { ...panel, logsOpen: true, logs } },
    commands: [cmdLoadBankMailLogs(wsId, panel.selectedAccountId, Remote.seqOf(logs))],
  };
}

function refreshLogs(model: Model, wsId: WorkspaceId | undefined): PageReturn<Model, Message> {
  const panel = model.bankMailFeedPanel;
  if (panel.selectedAccountId === null || wsId === undefined) return { model };
  const logs = Remote.load(panel.logs);
  return {
    model: { ...model, bankMailFeedPanel: { ...panel, logsOpen: true, logs } },
    commands: [cmdLoadBankMailLogs(wsId, panel.selectedAccountId, Remote.seqOf(logs))],
  };
}
