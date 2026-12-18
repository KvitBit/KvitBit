import type {
  BankAccountId,
  BankMailFeedView,
  BankMailInboundLogView,
  Page,
  UpdateBankMailFeedInput,
  WorkspaceId,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Copy from "lucide-react-native/icons/copy";
import ExternalLink from "lucide-react-native/icons/external-link";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import ShieldAlert from "lucide-react-native/icons/shield-exclamation-point";
import { useEffect, useMemo, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { copyText } from "../../platform/clipboard";
import { type RemoteHandle, useApi, useRemote } from "../../runtime/api-runtime";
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
import { InfoHint } from "../shared/info-hint";
import { forkFeatureEffect } from "../shared/ui-effect";
import {
  formatAllowedSenders,
  inboundOutcomeTone,
  isSafeGmailApproveUrl,
  parseAllowedSenders,
  shortTimestamp,
} from "./bank-mail-feed-model";
import type { BankAccountData } from "./workspace-data";

export interface BankMailFeedPanelProps {
  readonly workspaceId: WorkspaceId;
  readonly workspaceSlug: WorkspaceSlug;
  readonly account: BankAccountData;
  readonly editable: boolean;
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

  return (
    <Section title={`${account.name ?? account.iban} · ${t("settings.bankMailFeed.title")}`}>
      <RemoteView
        state={feedRemote.state}
        onRetry={feedRemote.reload}
        loading={<ListSkeleton rows={2} showLeading={false} label={t("common.state.loading")} />}
      >
        {(feed) => (
          <BankMailFeedContent
            workspaceId={workspaceId}
            workspaceSlug={workspaceSlug}
            bankAccountId={account.id}
            feed={feed}
            editable={editable}
            logsRemote={logsRemote}
            onUpdated={(next) => {
              feedRemote.set(next);
              onFeedChanged(next);
            }}
          />
        )}
      </RemoteView>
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
  readonly onUpdated: (feed: BankMailFeedView) => void;
}

function useFeedMutations({
  workspaceId,
  bankAccountId,
  editable,
  onUpdated,
}: Pick<BankMailFeedContentProps, "workspaceId" | "bankAccountId" | "editable" | "onUpdated">) {
  const api = useApi();
  const { t, text } = useI18n();
  const overlay = useOverlay();
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const patchFeed = Effect.fn("bank-mail-feed.patch")(function* (payload: UpdateBankMailFeedInput) {
    if (!editable || busy === true) return;
    setBusy(true);
    setError(null);
    const result = yield* fromMobilePromise(() =>
      api.run((client) =>
        client.bankMovements.updateFeed({
          params: { workspaceId, bankAccountId },
          payload,
        }),
      ),
    );
    setBusy(false);
    if (result._tag !== "Ok") {
      setError(text(describeError(result.error).text));
      return;
    }
    onUpdated(result.value);
    overlay.toast(t("settings.bankMailFeed.saved"));
  });

  const rotateFeed = Effect.fn("bank-mail-feed.rotate")(function* () {
    if (!editable || busy === true) return;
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
    setBusy(true);
    setError(null);
    const result = yield* fromMobilePromise(() =>
      api.run((client) =>
        client.bankMovements.rotateFeed({
          params: { workspaceId, bankAccountId },
        }),
      ),
    );
    setBusy(false);
    if (result._tag !== "Ok") {
      setError(text(describeError(result.error).text));
      return;
    }
    onUpdated(result.value);
    overlay.toast(t("settings.bankMailFeed.rotated"));
  });

  return { busy, error, patchFeed, rotateFeed };
}

function BankMailFeedContent({
  workspaceId,
  workspaceSlug,
  bankAccountId,
  feed,
  editable,
  logsRemote,
  onUpdated,
}: BankMailFeedContentProps) {
  const { t } = useI18n();
  const overlay = useOverlay();
  const [sendersText, setSendersText] = useState(() => formatAllowedSenders(feed.allowedSenders));
  const { busy, error, patchFeed, rotateFeed } = useFeedMutations({
    workspaceId,
    bankAccountId,
    editable,
    onUpdated,
  });

  useEffect(() => {
    setSendersText(formatAllowedSenders(feed.allowedSenders));
  }, [feed.allowedSenders]);

  const handleCopyAddress = (address: string) =>
    forkFeatureEffect(
      fromMobilePromise(() => copyText(address)).pipe(
        Effect.tap((ok) =>
          Effect.sync(() => {
            if (ok) overlay.toast(t("settings.bankMailFeed.copied"));
          }),
        ),
      ),
    );

  return (
    <View className="gap-3">
      <Card>
        <View className="flex-row items-center justify-between gap-2">
          <View className="flex-row items-center gap-2">
            <Badge
              label={
                feed.enabled
                  ? t("common.action.ok")
                  : t("enum.bankMailInboundOutcome.feed_disabled")
              }
              tone={feed.enabled ? "success" : "neutral"}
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
          value={feed.enabled}
          disabled={!(editable && feed.configured) || busy}
          onChange={(enabled) => forkFeatureEffect(patchFeed({ enabled }))}
        />
        {feed.address !== null && (
          <FeedAddressBox
            address={feed.address}
            editable={editable && feed.configured}
            busy={busy}
            onCopy={() => handleCopyAddress(feed.address ?? "")}
            onRotate={() => forkFeatureEffect(rotateFeed())}
          />
        )}
        <FeedForwardingControls
          allowForwarded={feed.allowForwarded}
          sendersText={sendersText}
          editable={editable && feed.configured}
          busy={busy}
          onChangeAllowForwarded={(allowForwarded) =>
            forkFeatureEffect(patchFeed({ allowForwarded }))
          }
          onChangeSendersText={setSendersText}
          onSaveSenders={() =>
            forkFeatureEffect(patchFeed({ allowedSenders: parseAllowedSenders(sendersText) }))
          }
        />
      </Card>
      <InboundLogsCard workspaceSlug={workspaceSlug} logsRemote={logsRemote} />
    </View>
  );
}

function FeedAddressBox({
  address,
  editable,
  busy,
  onCopy,
  onRotate,
}: {
  readonly address: string;
  readonly editable: boolean;
  readonly busy: boolean;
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
          busy={busy}
          onPress={onRotate}
        />
      </View>
    </View>
  );
}

function FeedForwardingControls({
  allowForwarded,
  sendersText,
  editable,
  busy,
  onChangeAllowForwarded,
  onChangeSendersText,
  onSaveSenders,
}: {
  readonly allowForwarded: boolean;
  readonly sendersText: string;
  readonly editable: boolean;
  readonly busy: boolean;
  readonly onChangeAllowForwarded: (value: boolean) => void;
  readonly onChangeSendersText: (value: string) => void;
  readonly onSaveSenders: () => void;
}) {
  const { t } = useI18n();
  return (
    <View className="gap-2 border-t border-outline-variant pt-2">
      <View className="flex-row items-center gap-2">
        <View className="flex-1">
          <SwitchRow
            label={t("settings.bankMailFeed.allowForwarded")}
            value={allowForwarded}
            disabled={!editable || busy}
            onChange={onChangeAllowForwarded}
          />
        </View>
        <InfoHint text={t("settings.bankMailFeed.allowForwardedHint")} />
      </View>
      {allowForwarded && (
        <View className="gap-2">
          <TextField
            testID="bank-mail-feed-allowed-senders"
            label={t("settings.bankMailFeed.allowedSenders")}
            labelAction={<InfoHint text={t("settings.bankMailFeed.allowedSendersHint")} />}
            value={sendersText}
            onChangeText={onChangeSendersText}
            disabled={!editable || busy}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View className="items-start">
            <Button
              testID="bank-mail-feed-save-senders"
              kind="tonal"
              label={t("common.action.save")}
              disabled={!editable}
              busy={busy}
              onPress={onSaveSenders}
            />
          </View>
        </View>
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
