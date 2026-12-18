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
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { request } from "../../app/api";
import { writeClipboard } from "../../app/browser";
import { apiCommand as cmd, type PageCommand } from "../../app/commands";
import { translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import type { MessageHandlers, PageContext, PageReturn } from "../../app/page";
import * as Remote from "../../app/remote";
import { sCopy } from "./copy";
import { canEditSettings, Message, type Model, type SettingsSection } from "./state";

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;

export const initialBankMailFeedPanel: Model["bankMailFeedPanel"] = {
  selectedAccountId: null,
  allowForwarded: false,
  allowedSendersText: "",
  saving: false,
  rotateDialog: { _tag: "Closed" },
  logsOpen: false,
  logs: Remote.idle,
};

const SAFE_GMAIL_APPROVE_URL =
  /^https:\/\/(?:mail-settings|mail|isolated\.mail)\.google\.com\/mail\/vf-[A-Za-z0-9_%-]+$/;
const SENDER_SEPARATORS = /[\n,;]+/;

/**
 * Strictly validates Gmail forwarding verification links: only `/mail/vf-...` approval links are
 * allowed, never `/mail/uf-...` cancel/unsubscribe links.
 */
export const isSafeGmailApproveUrl = (url: string | null): url is string =>
  url !== null && SAFE_GMAIL_APPROVE_URL.test(url) && !Str.includes("/mail/uf-")(url);

export const parseAllowedSenders = (raw: string): ReadonlyArray<string> =>
  Arr.dedupe(
    Arr.filter(Arr.map(Str.split(raw, SENDER_SEPARATORS), Str.trim), (entry) => entry !== ""),
  );

export const formatAllowedSenders = (senders: ReadonlyArray<string>): string =>
  Arr.join(senders, "\n");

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

const upsertFeed = (
  feeds: ReadonlyArray<BankMailFeedView>,
  next: BankMailFeedView,
): ReadonlyArray<BankMailFeedView> =>
  Arr.some(feeds, (feed) => feed.bankAccountId === next.bankAccountId)
    ? Arr.map(feeds, (feed) => (feed.bankAccountId === next.bankAccountId ? next : feed))
    : [...feeds, next];

// --- Commands ------------------------------------------------------------------------------------

const cmdLoadBankMailFeeds = (workspaceId: WorkspaceId, seq: number) =>
  cmd(
    Message,
    "Settings.LoadBankMailFeeds",
    request(
      (c) => c.bankMovements.listFeeds({ params: { workspaceId } }),
      (items): Message => Message.GotBankMailFeeds({ seq, items }),
      (failure): Message => Message.FailedBankMailFeeds({ seq, failure }),
    ),
  );

const cmdUpdateBankMailFeed = (
  workspaceId: WorkspaceId,
  bankAccountId: BankAccountId,
  payload: UpdateBankMailFeedInput,
) =>
  cmd(
    Message,
    "Settings.UpdateBankMailFeed",
    request(
      (c) => c.bankMovements.updateFeed({ params: { workspaceId, bankAccountId }, payload }),
      (feed): Message => Message.SavedBankMailFeed({ feed }),
      (failure): Message => Message.FailedBankMailAction({ failure }),
    ),
  );

const cmdRotateBankMailFeed = (workspaceId: WorkspaceId, bankAccountId: BankAccountId) =>
  cmd(
    Message,
    "Settings.RotateBankMailFeed",
    request(
      (c) => c.bankMovements.rotateFeed({ params: { workspaceId, bankAccountId } }),
      (feed): Message => Message.RotatedBankMailFeed({ feed }),
      (failure): Message => Message.FailedBankMailAction({ failure }),
    ),
  );

const cmdLoadBankMailLogs = (workspaceId: WorkspaceId, bankAccountId: BankAccountId, seq: number) =>
  cmd(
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

const cmdCopyText = (text: string, reply: Message): PageCommand<Message> =>
  cmd(Message, "Settings.CopyBankMailText", writeClipboard(text).pipe(Effect.as(reply)));

// --- Handlers ------------------------------------------------------------------------------------

const syncPanelFromFeed = (
  panel: Model["bankMailFeedPanel"],
  feed: BankMailFeedView | undefined,
): Model["bankMailFeedPanel"] => ({
  ...panel,
  allowForwarded: feed?.allowForwarded ?? false,
  allowedSendersText: formatAllowedSenders(feed?.allowedSenders ?? []),
  saving: false,
  rotateDialog: { _tag: "Closed" },
});

const selectFeed = (
  model: Model,
  bankAccountId: BankAccountId,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> => {
  const feeds = Remote.dataOf(model.bankMailFeeds) ?? [];
  const feed = findFeedForAccount(feeds, bankAccountId);
  const logs = wsId !== undefined ? Remote.load(Remote.idle) : Remote.idle;
  return {
    model: {
      ...model,
      actionFailure: null,
      bankMailFeedPanel: {
        ...syncPanelFromFeed(model.bankMailFeedPanel, feed),
        selectedAccountId: bankAccountId,
        logsOpen: true,
        logs,
      },
    },
    commands:
      wsId !== undefined ? [cmdLoadBankMailLogs(wsId, bankAccountId, Remote.seqOf(logs))] : [],
  };
};

const applySavedFeed = (
  model: Model,
  feed: BankMailFeedView,
  toastText: string,
): PageReturn<Model, Message> => {
  const current = Remote.dataOf(model.bankMailFeeds) ?? [];
  const nextFeeds = upsertFeed(current, feed);
  const isSelected = model.bankMailFeedPanel.selectedAccountId === feed.bankAccountId;
  return {
    model: {
      ...model,
      actionFailure: null,
      bankMailFeeds: {
        _tag: "Loaded",
        seq: Remote.seqOf(model.bankMailFeeds) + 1,
        data: nextFeeds,
      },
      bankMailFeedPanel: isSelected
        ? syncPanelFromFeed(model.bankMailFeedPanel, feed)
        : { ...model.bankMailFeedPanel, saving: false, rotateDialog: { _tag: "Closed" } },
    },
    outMessage: Intent_.toast(toastText, "info"),
  };
};

const toggleLogs = (model: Model, wsId: WorkspaceId | undefined): PageReturn<Model, Message> => {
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
};

const refreshLogs = (model: Model, wsId: WorkspaceId | undefined): PageReturn<Model, Message> => {
  const panel = model.bankMailFeedPanel;
  if (panel.selectedAccountId === null || wsId === undefined) return { model };
  const logs = Remote.load(panel.logs);
  return {
    model: { ...model, bankMailFeedPanel: { ...panel, logsOpen: true, logs } },
    commands: [cmdLoadBankMailLogs(wsId, panel.selectedAccountId, Remote.seqOf(logs))],
  };
};

const readHandlers = (model: Model) =>
  ({
    GotBankMailFeeds: ({ seq, items }) => {
      const next = Remote.succeed(model.bankMailFeeds, seq, items);
      if (next === model.bankMailFeeds) return { model };
      const selectedId = model.bankMailFeedPanel.selectedAccountId;
      const selectedFeed = selectedId === null ? undefined : findFeedForAccount(items, selectedId);
      return {
        model: {
          ...model,
          bankMailFeeds: next,
          bankMailFeedPanel:
            selectedFeed !== undefined && !model.bankMailFeedPanel.saving
              ? syncPanelFromFeed(model.bankMailFeedPanel, selectedFeed)
              : model.bankMailFeedPanel,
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
  }) satisfies Partial<UpdateHandlers>;

const feedConfigHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) => {
  const t = translator(ctx.locale);
  const panel = model.bankMailFeedPanel;
  return {
    SelectedBankMailFeed: ({ bankAccountId }) => selectFeed(model, bankAccountId, wsId),
    ClosedBankMailFeed: () => ({
      model: { ...model, bankMailFeedPanel: initialBankMailFeedPanel },
    }),
    ToggledBankMailEnabled: ({ bankAccountId, enabled }) => {
      if (wsId === undefined) return { model };
      return {
        model: {
          ...model,
          actionFailure: null,
          bankMailFeedPanel: { ...panel, selectedAccountId: bankAccountId, saving: true },
        },
        commands: [cmdUpdateBankMailFeed(wsId, bankAccountId, { enabled })],
      };
    },
    ToggledBankMailForwarded: ({ checked }) => ({
      model: { ...model, bankMailFeedPanel: { ...panel, allowForwarded: checked } },
    }),
    ChangedBankMailSenders: ({ value }) => ({
      model: { ...model, bankMailFeedPanel: { ...panel, allowedSendersText: value } },
    }),
    ClickedSaveBankMailFeed: () => {
      if (wsId === undefined || panel.selectedAccountId === null) return { model };
      return {
        model: { ...model, actionFailure: null, bankMailFeedPanel: { ...panel, saving: true } },
        commands: [
          cmdUpdateBankMailFeed(wsId, panel.selectedAccountId, {
            allowForwarded: panel.allowForwarded,
            allowedSenders: parseAllowedSenders(panel.allowedSendersText),
          }),
        ],
      };
    },
    SavedBankMailFeed: ({ feed }) =>
      applySavedFeed(model, feed, t.t("settings.bankMailFeed.saved")),
  } satisfies Partial<UpdateHandlers>;
};

const feedAddressAndLogHandlers = (
  model: Model,
  ctx: PageContext,
  wsId: WorkspaceId | undefined,
) => {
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
      applySavedFeed(model, feed, t.t("settings.bankMailFeed.rotated")),
    ToggledBankMailLogs: () => toggleLogs(model, wsId),
    ClickedRefreshBankMailLogs: () => refreshLogs(model, wsId),
    FailedBankMailAction: ({ failure }) => ({
      model: {
        ...model,
        actionFailure: failure,
        bankMailFeedPanel: { ...panel, saving: false, rotateDialog: { _tag: "Closed" } },
      },
    }),
  } satisfies Partial<UpdateHandlers>;
};

type Start = <A>(
  remote: Remote.Remote<A>,
  enabled: boolean,
  load: (id: WorkspaceId, seq: number) => PageCommand<Message>,
) => Remote.Remote<A>;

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
    ...feedConfigHandlers(model, ctx, wsId),
    ...feedAddressAndLogHandlers(model, ctx, wsId),
  }),
};
