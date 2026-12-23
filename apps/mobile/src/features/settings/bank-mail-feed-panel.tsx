import type {
  BankAccountId,
  BankMailFeedView,
  BankMailInboundLogView,
  Page,
  WorkspaceId,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import type { Autosave } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Copy from "lucide-react-native/icons/copy";
import ExternalLink from "lucide-react-native/icons/external-link";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import ShieldAlert from "lucide-react-native/icons/shield-exclamation-point";
import { type Dispatch, type SetStateAction, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { copyText } from "../../platform/clipboard";
import {
  type ApiRunner,
  editorWrite,
  type RemoteHandle,
  useApi,
  useRemote,
} from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { useTheme } from "../../theme/theme-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  IconButton,
  ListSkeleton,
  RemoteView,
  Section,
  SwitchRow,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { AutosaveStatus } from "../shared/autosave-status";
import { InfoHint } from "../shared/info-hint";
import { forkFeatureEffect } from "../shared/ui-effect";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  type WriteAdapter,
  whileCurrent,
} from "../shared/use-autosave";
import {
  areAllowedSendersValid,
  type BankMailFeedDirtyFields,
  type BankMailFeedDraft,
  CLEAN_FEED_DIRTY_FIELDS,
  canAutosaveFeedDraft,
  diffFeedPatch,
  dirtyFieldsFromDiff,
  feedDraftFromView,
  inboundOutcomeTone,
  isOlderFeedRevision,
  isSafeGmailApproveUrl,
  mergeFeedWithDraft,
  parseAllowedSenders,
  rebaseUntouchedDraft,
  sameFeedDraft,
  selectNewerFeed,
  shortTimestamp,
} from "./bank-mail-feed-model";
import type { BankAccountData } from "./workspace-data";

export interface BankMailFeedPanelProps {
  readonly workspaceId: WorkspaceId;
  readonly workspaceSlug: WorkspaceSlug;
  readonly account: BankAccountData;
  readonly editable: boolean;
  readonly initialFeed?: BankMailFeedView | undefined;
  readonly onFeedChanged: (feed: BankMailFeedView) => void;
}

const openApproveUrl = Effect.fn("bank-mail-feed.openApproveUrl")(function* (url: string) {
  if (!isSafeGmailApproveUrl(url)) return;
  yield* fromMobilePromise(() => Linking.openURL(url)).pipe(Effect.ignore);
});

export function BankMailFeedPanel({
  workspaceId,
  workspaceSlug,
  account,
  editable,
  initialFeed,
  onFeedChanged,
}: BankMailFeedPanelProps) {
  const { t } = useI18n();
  const feedRemote = useRemote(
    useMemo(
      () => (client: OnlineClient) =>
        client.bankMovements.getFeed({
          params: { workspaceId, bankAccountId: account.id },
        }),
      [workspaceId, account.id],
    ),
  );
  const logsRemote = useRemote(
    useMemo(
      () => (client: OnlineClient) =>
        client.bankMovements.listInboundLogs({
          params: { workspaceId, bankAccountId: account.id },
          query: {},
        }),
      [workspaceId, account.id],
    ),
  );

  const resolvedFeed = selectNewerFeed({
    remote: feedRemote.state._tag === "Ready" ? feedRemote.state.value : undefined,
    fallback: initialFeed,
  });
  const renderContent = (feed: BankMailFeedView) => (
    <BankMailFeedContent
      workspaceId={workspaceId}
      workspaceSlug={workspaceSlug}
      bankAccountId={account.id}
      feed={feed}
      editable={editable}
      logsRemote={logsRemote}
      onFeedChanged={onFeedChanged}
      onUpdated={(next) => {
        feedRemote.set(next);
      }}
    />
  );

  return (
    <Section title={`${account.name ?? account.iban} · ${t("settings.bankMailFeed.title")}`}>
      {resolvedFeed !== undefined ? (
        renderContent(resolvedFeed)
      ) : (
        <RemoteView
          state={feedRemote.state}
          onRetry={feedRemote.reload}
          loading={<ListSkeleton rows={2} showLeading={false} label={t("common.state.loading")} />}
        >
          {renderContent}
        </RemoteView>
      )}
    </Section>
  );
}

interface BankMailFeedContentProps {
  readonly workspaceId: WorkspaceId;
  readonly workspaceSlug: WorkspaceSlug;
  readonly bankAccountId: BankAccountId;
  readonly feed: BankMailFeedView;
  readonly editable: boolean;
  readonly logsRemote: Pick<RemoteHandle<Page<BankMailInboundLogView>>, "state" | "reload">;
  readonly onFeedChanged: (feed: BankMailFeedView) => void;
  readonly onUpdated: (feed: BankMailFeedView) => void;
}

type FeedAutosaveStatusTag = Autosave<UiError>["status"]["_tag"];

interface FeedSyncRefs {
  readonly draft: { current: BankMailFeedDraft };
  readonly dirtyFields: { current: BankMailFeedDirtyFields };
  readonly serverFeed: { current: BankMailFeedView };
  readonly publishedFeeds: { current: WeakSet<BankMailFeedView> };
  readonly status: { current: FeedAutosaveStatusTag };
  readonly onFeedChanged: { current: (feed: BankMailFeedView) => void };
}

function useFeedAutosave({
  workspaceId,
  bankAccountId,
  feed,
  canEdit,
  onFeedChanged,
  onUpdated,
}: {
  readonly workspaceId: WorkspaceId;
  readonly bankAccountId: BankAccountId;
  readonly feed: BankMailFeedView;
  readonly canEdit: boolean;
  readonly onFeedChanged: (feed: BankMailFeedView) => void;
  readonly onUpdated: (feed: BankMailFeedView) => void;
}) {
  const api = useApi();
  const { text } = useI18n();
  const [draft, setDraft] = useState<BankMailFeedDraft>(() => feedDraftFromView(feed));
  const [error, setError] = useState<string | null>(null);
  const refs = useFeedSyncRefs(draft, feed, onFeedChanged);

  const autosave = useAutosave<BankMailFeedDraft, BankMailFeedView>({
    adapter: makeFeedWriteAdapter({
      api,
      workspaceId,
      bankAccountId,
      getServerFeed: () => refs.serverFeed.current,
      describeUiError: (err) => text(describeError(err).text),
      setError,
      onStart: () => refs.onFeedChanged.current(publishMergedFeed(refs, refs.serverFeed.current)),
      onRollback: () => refs.onFeedChanged.current(refs.serverFeed.current),
    }),
    getPayload: () => refs.draft.current,
    validate: () => ({
      valid: canAutosaveFeedDraft({ draft: refs.draft.current, server: refs.serverFeed.current }),
    }),
    onAcknowledged: (serverFeed) => {
      const merged = confirmServerFeed(refs, serverFeed);
      if (merged !== null) refs.onFeedChanged.current(merged);
    },
    onConfirmed: (serverFeed) => {
      if (serverFeed === undefined) return;
      if (isOlderFeedRevision({ incoming: serverFeed, current: refs.serverFeed.current })) return;
      syncDraftState(setDraft, refs.draft.current);
      onUpdated(publishMergedFeed(refs, refs.serverFeed.current));
    },
  });

  syncStatusRefs(refs, autosave.state.status._tag);
  useFeedLifecycleEffects(feed, refs, setDraft);

  const applyToggle = (patch: Partial<Pick<BankMailFeedDraft, "enabled" | "allowForwarded">>) => {
    if (!canEdit) return;
    const next: BankMailFeedDraft = { ...refs.draft.current, ...patch };
    refs.draft.current = next;
    refs.dirtyFields.current = markDirtyFields(refs.dirtyFields.current, patch);
    refs.status.current = "Dirty";
    setDraft(next);
    refs.onFeedChanged.current(publishMergedFeed(refs, refs.serverFeed.current));
    autosave.markDirty("discrete");
  };

  const editSendersText = (sendersText: string) => {
    if (!canEdit) return;
    const next: BankMailFeedDraft = { ...refs.draft.current, sendersText };
    refs.draft.current = next;
    refs.dirtyFields.current = { ...refs.dirtyFields.current, senders: true };
    refs.status.current = "Dirty";
    setDraft(next);
    autosave.markDirty("text");
  };

  const acceptExternalFeed = (serverFeed: BankMailFeedView) => {
    const merged = confirmServerFeed(refs, serverFeed);
    if (merged === null) return;
    syncDraftState(setDraft, refs.draft.current);
    refs.onFeedChanged.current(merged);
    onUpdated(merged);
  };

  return {
    draft,
    error,
    setError,
    autosave,
    toggleEnabled: (enabled: boolean) => applyToggle({ enabled }),
    toggleAllowForwarded: (allowForwarded: boolean) => applyToggle({ allowForwarded }),
    editSendersText,
    acceptExternalFeed,
  };
}

function useFeedSyncRefs(
  draft: BankMailFeedDraft,
  feed: BankMailFeedView,
  onFeedChanged: (feed: BankMailFeedView) => void,
): FeedSyncRefs {
  const draftRef = useRef<BankMailFeedDraft>(draft);
  const dirtyFieldsRef = useRef<BankMailFeedDirtyFields>(CLEAN_FEED_DIRTY_FIELDS);
  const serverFeedRef = useRef<BankMailFeedView>(feed);
  const publishedFeedsRef = useRef<WeakSet<BankMailFeedView>>(new WeakSet());
  const statusRef = useRef<FeedAutosaveStatusTag>("Clean");
  const onFeedChangedRef = useRef(onFeedChanged);
  onFeedChangedRef.current = onFeedChanged;
  const bundleRef = useRef<FeedSyncRefs | null>(null);
  if (bundleRef.current === null) {
    bundleRef.current = {
      draft: draftRef,
      dirtyFields: dirtyFieldsRef,
      serverFeed: serverFeedRef,
      publishedFeeds: publishedFeedsRef,
      status: statusRef,
      onFeedChanged: onFeedChangedRef,
    };
  }
  return bundleRef.current;
}

function syncDraftState(
  setDraft: Dispatch<SetStateAction<BankMailFeedDraft>>,
  next: BankMailFeedDraft,
) {
  setDraft((prev) => (sameFeedDraft({ left: prev, right: next }) ? prev : next));
}

function syncStatusRefs(refs: FeedSyncRefs, status: FeedAutosaveStatusTag) {
  refs.status.current = status;
  if (status === "Clean") {
    refs.dirtyFields.current = CLEAN_FEED_DIRTY_FIELDS;
  } else if (status === "Saved") {
    refs.dirtyFields.current = dirtyFieldsFromDiff({
      draft: refs.draft.current,
      server: refs.serverFeed.current,
    });
  }
}

function markDirtyFields(
  current: BankMailFeedDirtyFields,
  patch: Partial<Pick<BankMailFeedDraft, "enabled" | "allowForwarded">>,
): BankMailFeedDirtyFields {
  return {
    enabled: patch.enabled !== undefined ? true : current.enabled,
    allowForwarded: patch.allowForwarded !== undefined ? true : current.allowForwarded,
    senders: current.senders,
  };
}

function publishMergedFeed(refs: FeedSyncRefs, serverFeed: BankMailFeedView): BankMailFeedView {
  const merged = mergeFeedWithDraft({ server: serverFeed, draft: refs.draft.current });
  refs.publishedFeeds.current.add(merged);
  return merged;
}

function confirmServerFeed(
  refs: FeedSyncRefs,
  serverFeed: BankMailFeedView,
): BankMailFeedView | null {
  if (isOlderFeedRevision({ incoming: serverFeed, current: refs.serverFeed.current })) return null;
  refs.serverFeed.current = serverFeed;
  refs.draft.current = rebaseUntouchedDraft({
    draft: refs.draft.current,
    server: serverFeed,
    dirty: refs.dirtyFields.current,
  });
  return publishMergedFeed(refs, serverFeed);
}

function isPendingFeedStatus(status: FeedAutosaveStatusTag): boolean {
  return status === "Dirty" || status === "Saving" || status === "WaitingToSync";
}

function useFeedLifecycleEffects(
  feed: BankMailFeedView,
  refs: FeedSyncRefs,
  setDraft: Dispatch<SetStateAction<BankMailFeedDraft>>,
) {
  useEffect(() => {
    if (refs.publishedFeeds.current.has(feed)) return;
    if (isOlderFeedRevision({ incoming: feed, current: refs.serverFeed.current })) return;
    refs.serverFeed.current = feed;
    const status = refs.status.current;
    const nextDraft =
      status === "Clean"
        ? feedDraftFromView(feed)
        : rebaseUntouchedDraft({
            draft: refs.draft.current,
            server: feed,
            dirty: refs.dirtyFields.current,
          });
    refs.draft.current = nextDraft;
    syncDraftState(setDraft, nextDraft);
    const activeFlagsDiffer =
      isPendingFeedStatus(status) &&
      (nextDraft.enabled !== feed.enabled || nextDraft.allowForwarded !== feed.allowForwarded);
    if (activeFlagsDiffer) {
      refs.onFeedChanged.current(publishMergedFeed(refs, feed));
    }
  }, [feed, refs, setDraft]);

  // Roll back the shared list badge if the panel unmounts with an abandoned failed/invalid draft.
  useEffect(
    () => () => {
      const status = refs.status.current;
      if (status === "Failed" || status === "ValidationError") {
        refs.onFeedChanged.current(refs.serverFeed.current);
      }
    },
    [refs],
  );
}

function makeFeedWriteAdapter({
  api,
  workspaceId,
  bankAccountId,
  getServerFeed,
  describeUiError,
  setError,
  onStart,
  onRollback,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly bankAccountId: BankAccountId;
  readonly getServerFeed: () => BankMailFeedView;
  readonly describeUiError: (error: Parameters<typeof describeError>[0]) => string;
  readonly setError: (error: string | null) => void;
  readonly onStart: () => void;
  readonly onRollback: () => void;
}): WriteAdapter<BankMailFeedDraft, BankMailFeedView> {
  return {
    write: Effect.fnUntraced(function* (
      current: BankMailFeedDraft,
      isCurrent: () => boolean,
    ): Effect.fn.Return<AutosaveAdapterResult<BankMailFeedView>> {
      const publishError = whileCurrent(isCurrent)(setError);
      publishError(null);
      const payload = diffFeedPatch({ draft: current, server: getServerFeed() });
      if (payload === null) return { _tag: "Confirmed" };
      onStart();
      const result = yield* Effect.promise(() =>
        api.store((store) =>
          store
            .write("bankMovements.updateFeed", { workspaceId, bankAccountId, payload })
            .pipe(
              Effect.flatMap(editorWrite({ store, scope: { _tag: "Workspace", workspaceId } })),
            ),
        ),
      );
      if (result._tag === "Ok") {
        return result.value._tag === "Queued"
          ? { _tag: "Queued", intentId: result.value.intent.id }
          : { _tag: "Confirmed", value: result.value.value };
      }
      onRollback();
      publishError(describeUiError(result.error));
      return autosaveOutcomeFromError(result.error);
    }),
  };
}

function useRotateFeed({
  workspaceId,
  bankAccountId,
  canEdit,
  setError,
  onRotated,
}: {
  readonly workspaceId: WorkspaceId;
  readonly bankAccountId: BankAccountId;
  readonly canEdit: boolean;
  readonly setError: (error: string | null) => void;
  readonly onRotated: (feed: BankMailFeedView) => void;
}) {
  const api = useApi();
  const { t, text } = useI18n();
  const overlay = useOverlay();
  const [rotating, setRotating] = useState<boolean>(false);

  const rotateFeed = Effect.fn("bank-mail-feed.rotate")(function* () {
    if (!canEdit || rotating === true) return;
    const confirmed = yield* fromMobilePromise(() =>
      overlay.confirm({
        title: t("settings.bankMailFeed.rotateTitle"),
        body: t("settings.bankMailFeed.rotateBody"),
        confirmLabel: t("settings.bankMailFeed.rotate"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
    if (!confirmed) return;
    setRotating(true);
    setError(null);
    const result = yield* fromMobilePromise(() =>
      api.run((client) =>
        client.bankMovements.rotateFeed({
          params: { workspaceId, bankAccountId },
        }),
      ),
    );
    setRotating(false);
    if (result._tag !== "Ok") {
      setError(text(describeError(result.error).text));
      return;
    }
    onRotated(result.value);
    overlay.toast(t("settings.bankMailFeed.rotated"));
  });

  return { rotating, rotateFeed };
}

function BankMailFeedContent({
  workspaceId,
  workspaceSlug,
  bankAccountId,
  feed,
  editable,
  logsRemote,
  onFeedChanged,
  onUpdated,
}: BankMailFeedContentProps) {
  const { t } = useI18n();
  const overlay = useOverlay();
  const canEdit = editable && feed.configured;
  const controller = useFeedAutosave({
    workspaceId,
    bankAccountId,
    feed,
    canEdit,
    onFeedChanged,
    onUpdated,
  });
  const { rotating, rotateFeed } = useRotateFeed({
    workspaceId,
    bankAccountId,
    canEdit,
    setError: controller.setError,
    onRotated: controller.acceptExternalFeed,
  });
  const { draft, error, autosave } = controller;
  const sendersError = areAllowedSendersValid(parseAllowedSenders(draft.sendersText))
    ? null
    : t("issue.bank_mail_feed.allowed_sender_invalid");

  return (
    <View className="gap-3">
      <Card>
        <View className="flex-row items-center justify-between gap-2">
          <View className="flex-row items-center gap-2">
            <Badge
              label={
                draft.enabled
                  ? t("common.action.ok")
                  : t("enum.bankMailInboundOutcome.feed_disabled")
              }
              tone={draft.enabled ? "success" : "neutral"}
            />
            {feed.lastReceivedAt !== null && (
              <Text variant="meta" color="onSurfaceVariant" numeric>
                {t("settings.bankMailFeed.lastReceived", {
                  date: shortTimestamp(feed.lastReceivedAt),
                })}
              </Text>
            )}
          </View>
          <InfoHint
            testID="bank-mail-feed-info"
            text={`${t("settings.bankMailFeed.intro")} ${t("settings.bankMailFeed.monetaFloorHint")}`}
          />
        </View>
        {error !== null && <Banner text={error} tone="error" />}
        {!feed.configured && <Banner text={t("settings.bankMailFeed.notConfigured")} tone="info" />}
        <SwitchRow
          label={t("settings.bankMailFeed.enabled")}
          value={draft.enabled}
          disabled={!canEdit}
          onChange={controller.toggleEnabled}
        />
        {feed.address !== null && (
          <FeedAddressBox
            address={feed.address}
            editable={canEdit}
            rotating={rotating}
            onCopy={() =>
              copyWithToast(feed.address ?? "", t("settings.bankMailFeed.copied"), overlay)
            }
            onRotate={() => forkFeatureEffect(rotateFeed())}
          />
        )}
        <FeedForwardingControls
          allowForwarded={draft.allowForwarded}
          sendersText={draft.sendersText}
          sendersError={sendersError}
          editable={canEdit}
          onChangeAllowForwarded={controller.toggleAllowForwarded}
          onChangeSendersText={controller.editSendersText}
          onBlurSenders={autosave.flush}
        />
        {canEdit && (
          <View className="min-h-6 justify-center">
            <AutosaveStatus state={autosave.state} onRetry={autosave.retry} />
          </View>
        )}
      </Card>
      <InboundLogsCard workspaceSlug={workspaceSlug} logsRemote={logsRemote} />
    </View>
  );
}

function FeedAddressBox({
  address,
  editable,
  rotating,
  onCopy,
  onRotate,
}: {
  readonly address: string;
  readonly editable: boolean;
  readonly rotating: boolean;
  readonly onCopy: () => void;
  readonly onRotate: () => void;
}) {
  const { t } = useI18n();
  return (
    <View className="gap-2 border-t border-outline-variant pt-3">
      <Text variant="labelMedium" color="onSurfaceVariant">
        {t("settings.bankMailFeed.address")}
      </Text>
      <View className="rounded-control border border-outline-variant bg-surface-container-low px-3 py-2.5">
        <Text variant="bodyMedium" numeric selectable testID="bank-mail-feed-address">
          {address}
        </Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button
          testID="bank-mail-feed-copy"
          kind="tonal"
          icon={Copy}
          label={t("settings.bankMailFeed.copyAddress")}
          onPress={onCopy}
        />
        <Button
          testID="bank-mail-feed-rotate"
          kind="outlined"
          icon={RefreshCw}
          label={t("settings.bankMailFeed.rotate")}
          disabled={!editable}
          busy={rotating}
          onPress={onRotate}
        />
      </View>
    </View>
  );
}

function FeedForwardingControls({
  allowForwarded,
  sendersText,
  sendersError,
  editable,
  onChangeAllowForwarded,
  onChangeSendersText,
  onBlurSenders,
}: {
  readonly allowForwarded: boolean;
  readonly sendersText: string;
  readonly sendersError: string | null;
  readonly editable: boolean;
  readonly onChangeAllowForwarded: (value: boolean) => void;
  readonly onChangeSendersText: (value: string) => void;
  readonly onBlurSenders: () => void;
}) {
  const { t } = useI18n();
  return (
    <View className="gap-2 border-t border-outline-variant pt-2">
      <View className="flex-row items-center gap-2">
        <View className="flex-1">
          <SwitchRow
            label={t("settings.bankMailFeed.allowForwarded")}
            value={allowForwarded}
            disabled={!editable}
            onChange={onChangeAllowForwarded}
          />
        </View>
        <InfoHint text={t("settings.bankMailFeed.allowForwardedHint")} />
      </View>
      {allowForwarded && (
        <TextField
          testID="bank-mail-feed-allowed-senders"
          label={t("settings.bankMailFeed.allowedSenders")}
          labelAction={<InfoHint text={t("settings.bankMailFeed.allowedSendersHint")} />}
          value={sendersText}
          error={sendersError}
          onChangeText={onChangeSendersText}
          onBlur={onBlurSenders}
          disabled={!editable}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
        />
      )}
    </View>
  );
}

function InboundLogsCard({
  workspaceSlug,
  logsRemote,
}: {
  readonly workspaceSlug: WorkspaceSlug;
  readonly logsRemote: BankMailFeedContentProps["logsRemote"];
}) {
  const { t } = useI18n();
  return (
    <Card>
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="titleSmall" className="flex-1">
          {t("settings.bankMailFeed.logsTitle")}
        </Text>
        <IconButton
          testID="bank-mail-feed-logs-refresh"
          icon={RefreshCw}
          label={t("common.action.refresh")}
          onPress={logsRemote.reload}
        />
      </View>
      <RemoteView
        state={logsRemote.state}
        onRetry={logsRemote.reload}
        loading={<ListSkeleton rows={2} showLeading={false} label={t("common.state.loading")} />}
      >
        {(page) =>
          page.items.length === 0 ? (
            <Text variant="meta" color="onSurfaceVariant">
              {t("settings.bankMailFeed.logsEmpty")}
            </Text>
          ) : (
            <View className="gap-2">
              {Arr.map(page.items, (entry) => (
                <InboundLogRow key={entry.id} entry={entry} workspaceSlug={workspaceSlug} />
              ))}
            </View>
          )
        }
      </RemoteView>
    </Card>
  );
}

function copyWithToast(
  value: string,
  toastMessage: string,
  overlay: ReturnType<typeof useOverlay>,
) {
  forkFeatureEffect(
    fromMobilePromise(() => copyText(value)).pipe(
      Effect.tap((ok) =>
        Effect.sync(() => {
          if (ok) overlay.toast(toastMessage);
        }),
      ),
    ),
  );
}

function InboundLogHeader({ entry }: { readonly entry: BankMailInboundLogView }) {
  const { t } = useI18n();
  const theme = useTheme();
  const AuthIcon = entry.authPassed ? ShieldCheck : ShieldAlert;
  const authColor = entry.authPassed ? theme.extended.paid.color : theme.colors.error;
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-2">
      <View className="flex-row flex-wrap items-center gap-1.5">
        <Badge
          label={t(enumKey({ name: "bankMailInboundOutcome", value: entry.outcome }))}
          tone={inboundOutcomeTone(entry.outcome)}
        />
        {entry.bankProvider !== null && (
          <Badge
            label={t(enumKey({ name: "bankProvider", value: entry.bankProvider }))}
            tone="neutral"
          />
        )}
        <AuthIcon size={14} color={authColor} />
        {entry.authDetail !== null && (
          <InfoHint
            text={`${t(entry.authPassed ? "settings.bankMailFeed.logAuthPassed" : "settings.bankMailFeed.logAuthFailed")}: ${entry.authDetail}`}
          />
        )}
      </View>
      <Text variant="meta" color="onSurfaceVariant" numeric>
        {shortTimestamp(entry.receivedAt)}
      </Text>
    </View>
  );
}

function InboundLogRow({
  entry,
  workspaceSlug,
}: {
  readonly entry: BankMailInboundLogView;
  readonly workspaceSlug: WorkspaceSlug;
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const overlay = useOverlay();
  const confirmation = entry.forwardingConfirmation;

  return (
    <View
      testID={`bank-mail-log-${entry.id}`}
      className="gap-2 rounded-control border border-outline-variant bg-surface-container-low p-3"
    >
      <InboundLogHeader entry={entry} />
      <View className="gap-0.5">
        <Text variant="bodySmall" numeric numberOfLines={1}>
          {entry.fromAddress}
        </Text>
        <Text variant="meta" color="onSurfaceVariant" numberOfLines={2}>
          {entry.subject}
        </Text>
      </View>
      {confirmation !== null && (
        <ForwardingConfirmationBox
          email={confirmation.requesterEmail ?? entry.fromAddress}
          code={confirmation.confirmationCode}
          approveUrl={confirmation.approveUrl}
          onCopyCode={(code) => copyWithToast(code, t("common.toast.copied"), overlay)}
        />
      )}
      {entry.movementId !== null && (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (entry.movementId === null) return;
            navigate({ _tag: "BankMovement", ws: workspaceSlug, id: entry.movementId });
          }}
          className="flex-row items-center gap-1 self-start rounded-badge bg-secondary-container px-2.5 py-1 active:opacity-75"
        >
          <Text variant="labelMedium" color="onSecondaryContainer">
            {t("bankMovements.detail.title")}
          </Text>
          <ArrowUpRight size={13} color={theme.colors.onSecondaryContainer} />
        </Pressable>
      )}
    </View>
  );
}

function ForwardingConfirmationBox({
  email,
  code,
  approveUrl,
  onCopyCode,
}: {
  readonly email: string;
  readonly code: string | null;
  readonly approveUrl: string | null | undefined;
  readonly onCopyCode: (code: string) => void;
}) {
  const { t } = useI18n();
  const safeApprove = isSafeGmailApproveUrl(approveUrl) ? approveUrl : null;
  return (
    <View className="gap-2 rounded-control border border-outline bg-secondary-container/40 p-2.5">
      <Text variant="bodySmall">{t("settings.bankMailFeed.forwardingConfirm", { email })}</Text>
      {code !== null && (
        <Text variant="meta" color="onSurfaceVariant" numeric>
          {t("settings.bankMailFeed.forwardingCode", { code })}
        </Text>
      )}
      <View className="flex-row flex-wrap gap-2">
        {code !== null && (
          <Button
            kind="outlined"
            icon={Copy}
            label={t("common.action.copy")}
            onPress={() => onCopyCode(code)}
          />
        )}
        {safeApprove !== null && (
          <Button
            testID="bank-mail-feed-approve-forwarding"
            kind="filled"
            icon={ExternalLink}
            label={t("settings.bankMailFeed.forwardingApprove")}
            onPress={() => forkFeatureEffect(openApproveUrl(safeApprove))}
          />
        )}
      </View>
    </View>
  );
}
