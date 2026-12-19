/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Bank Mail Feed views inside Settings -> Bank accounts (Screen 01, `01-v2.html`).
 * Zero filler copy: concise status badges, mono address box with copy/rotate, forwarding settings,
 * expandable 14-day inbound log with strictly `/mail/vf-...` Gmail Approve link, and ⓘ InfoTips.
 */
import type { BankMailFeedView, BankMailInboundLogView } from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { AutosaveStatus } from "../../app/autosave-view";
import { textOf, translator } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  Badge,
  type BadgeTone,
  Banner,
  Button,
  Card,
  Checkbox,
  Dialog,
  InfoTip,
  LinkButton,
  Skeleton,
  TextArea,
} from "../../ui/kit";
import { buttonVariants, cn, ui } from "../../ui/styles";
import { findFeedForAccount, isSafeGmailApproveUrl } from "./bank-mail-feed";
import { sCopy } from "./copy";
import type { BankAccount } from "./models";
import { Message, type Model } from "./state";

const shortTimestamp = (iso: string): string => Str.replace("T", " ")(Str.slice(0, 16)(iso));

const outcomeTone = (outcome: BankMailInboundLogView["outcome"]): BadgeTone => {
  switch (outcome) {
    case "matched":
      return "paid";
    case "unmatched":
      return "overdue";
    case "forwarding_confirmation":
      return "proforma";
    case "auth_rejected":
    case "unparseable":
      return "error";
    default:
      return "neutral";
  }
};

export const viewBankMailFeedCell = ({
  account,
  feeds,
  ctx,
}: {
  readonly account: BankAccount;
  readonly feeds: ReadonlyArray<BankMailFeedView>;
  readonly ctx: PageContext;
}): Markup => {
  const t = translator(ctx.locale);
  const feed = findFeedForAccount(feeds, account.id);
  if (feed === undefined) return <Badge label={sCopy(ctx.locale, "mailFeed.off")} tone="neutral" />;
  if (!feed.configured) {
    return (
      <div class={ui.row}>
        <Badge label={sCopy(ctx.locale, "mailFeed.off")} tone="neutral" />
        <InfoTip
          id={`kb-feed-unconfigured-${account.id}`}
          label={t.t("settings.bankMailFeed.title")}
          text={t.t("settings.bankMailFeed.notConfigured")}
        />
      </div>
    );
  }
  return (
    <div class={ui.row}>
      <Badge
        label={sCopy(ctx.locale, feed.enabled ? "mailFeed.active" : "mailFeed.off")}
        tone={feed.enabled ? "paid" : "neutral"}
      />
      {feed.enabled && feed.lastReceivedAt !== null && (
        <span class={cn(ui.small, ui.muted, ui.mono)}>{shortTimestamp(feed.lastReceivedAt)}</span>
      )}
    </div>
  );
};

const viewForwardingConfirmation = ({
  log,
  ctx,
  send,
}: {
  readonly log: BankMailInboundLogView;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}): Markup | null => {
  const info = log.forwardingConfirmation;
  if (info === null) return null;
  const t = translator(ctx.locale);
  const safeApproveUrl = isSafeGmailApproveUrl(info.approveUrl) ? info.approveUrl : null;
  return (
    <div
      class="flex flex-wrap items-center justify-between gap-2 rounded-control border border-primary/30 bg-primary-container/35 px-2.5 py-2"
      data-slot="forwarding-confirmation"
    >
      <div class={ui.row}>
        {info.requesterEmail !== null && (
          <span class={cn(ui.mono, "text-xs")}>{info.requesterEmail}</span>
        )}
        {info.confirmationCode !== null && (
          <span class={cn(ui.small, ui.muted)}>
            {t.t("settings.bankMailFeed.forwardingCode", { code: info.confirmationCode })}
          </span>
        )}
      </div>
      <div class={ui.row}>
        {info.confirmationCode !== null && (
          <Button
            label={sCopy(ctx.locale, "mailFeed.copyCode")}
            icon={<Icon name="copy" size={14} />}
            small={true}
            testId={`bank-mail-copy-code-${log.id}`}
            onClick={send(Message.ClickedCopyForwardingCode({ code: info.confirmationCode }))}
          />
        )}
        {safeApproveUrl !== null && (
          <a
            class={buttonVariants({ variant: "primary", size: "small" })}
            href={safeApproveUrl}
            data-testid={`bank-mail-approve-${log.id}`}
            {...{ target: "_blank", rel: "noopener noreferrer" }}
          >
            <Icon name="externalLink" size={14} />
            {t.t("settings.bankMailFeed.forwardingApprove")}
          </a>
        )}
      </div>
    </div>
  );
};

const viewInboundLogItem = ({
  log,
  ctx,
  send,
}: {
  readonly log: BankMailInboundLogView;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}): Markup => {
  const t = translator(ctx.locale);
  const ws = ctx.workspace?.slug;
  const outcomeLabel = textOf(
    t,
    I18n.enumText({ name: "bankMailInboundOutcome", value: log.outcome }),
  );
  const providerLabel =
    log.bankProvider === null
      ? null
      : textOf(t, I18n.enumText({ name: "bankProvider", value: log.bankProvider }));
  const detailText = Arr.join(
    Arr.filter(
      [log.authDetail, log.errorCode, log.preview],
      (v): v is string => v !== null && v !== "",
    ),
    " · ",
  );
  return (
    <div
      key={log.id}
      class="flex flex-col gap-2 rounded-control border border-outline-variant bg-surface-container-lowest px-3 py-2.5"
      data-testid={`bank-mail-log-${log.id}`}
    >
      <div class={ui.spread}>
        <div class={ui.row}>
          <Badge label={outcomeLabel} tone={outcomeTone(log.outcome)} />
          <Badge
            label={
              log.authPassed
                ? t.t("settings.bankMailFeed.logAuthPassed")
                : t.t("settings.bankMailFeed.logAuthFailed")
            }
            tone={log.authPassed ? "outline" : "error"}
          />
          {providerLabel !== null && <Badge label={providerLabel} tone="outline" />}
          <span class={cn(ui.mono, "text-xs break-all")}>{log.fromAddress}</span>
          {detailText !== "" && (
            <InfoTip id={`kb-log-detail-${log.id}`} label={outcomeLabel} text={detailText} />
          )}
        </div>
        <div class={ui.row}>
          <span class={cn(ui.small, ui.muted, ui.mono)}>{shortTimestamp(log.receivedAt)}</span>
          {log.movementId !== null && ws !== undefined && (
            <LinkButton
              label={sCopy(ctx.locale, "mailFeed.openMovement")}
              href={href({ _tag: "BankMovement", ws, id: log.movementId })}
              variant="ghost"
              small={true}
            />
          )}
        </div>
      </div>
      {log.subject !== "" && <div class={cn(ui.small, ui.muted)}>{log.subject}</div>}
      {viewForwardingConfirmation({ log, ctx, send })}
    </div>
  );
};

const viewInboundLogs = ({
  model,
  ctx,
  send,
}: {
  readonly model: Model;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}): Markup => {
  const t = translator(ctx.locale);
  const panel = model.bankMailFeedPanel;
  const loading = Remote.isPending(panel.logs);
  return (
    <div class="flex flex-col gap-2.5 border-t border-outline-variant pt-3">
      <div class={ui.spread}>
        <div class={ui.row}>
          <strong class="text-sm">{t.t("settings.bankMailFeed.logsTitle")}</strong>
          <InfoTip
            id="kb-bank-mail-logs-tip"
            label={t.t("settings.bankMailFeed.logsTitle")}
            text={sCopy(ctx.locale, "mailFeed.logsHint")}
          />
        </div>
        <div class={ui.row}>
          <Button
            label={sCopy(ctx.locale, panel.logsOpen ? "mailFeed.hideLogs" : "mailFeed.showLogs")}
            variant="ghost"
            small={true}
            testId="bank-mail-toggle-logs"
            onClick={send(Message.ToggledBankMailLogs())}
          />
          {panel.logsOpen && (
            <Button
              label={sCopy(ctx.locale, "mailFeed.refresh")}
              icon={<Icon name="refresh" size={14} />}
              small={true}
              busy={loading}
              testId="bank-mail-refresh-logs"
              onClick={send(Message.ClickedRefreshBankMailLogs())}
            />
          )}
        </div>
      </div>
      {panel.logsOpen && viewInboundLogsBody({ panel, loading, ctx, send, t })}
    </div>
  );
};

const viewInboundLogsBody = ({
  panel,
  loading,
  ctx,
  send,
  t,
}: {
  readonly panel: Model["bankMailFeedPanel"];
  readonly loading: boolean;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
  readonly t: ReturnType<typeof translator>;
}): Markup => {
  if (panel.logs._tag === "Failed") {
    return <Banner tone="error" text={textOf(t, panel.logs.failure.text)} />;
  }
  const items = Remote.dataOf(panel.logs) ?? [];
  if (loading && items.length === 0) {
    return (
      <div class={ui.stack}>
        <Skeleton height="3rem" radius="control" />
        <Skeleton height="3rem" radius="control" />
      </div>
    );
  }
  if (items.length === 0) {
    return <p class={cn(ui.small, ui.muted)}>{t.t("settings.bankMailFeed.logsEmpty")}</p>;
  }
  return (
    <div class={ui.stack}>{Arr.map(items, (log) => viewInboundLogItem({ log, ctx, send }))}</div>
  );
};

const viewReceivingAddress = ({
  feed,
  panel,
  ctx,
  send,
}: {
  readonly feed: BankMailFeedView;
  readonly panel: Model["bankMailFeedPanel"];
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}): Markup | null => {
  if (feed.address === null) return null;
  const t = translator(ctx.locale);
  const address = feed.address;
  return (
    <div class="flex flex-col gap-1.5">
      <div class={ui.row}>
        <strong class="text-xs">{t.t("settings.bankMailFeed.address")}</strong>
        <InfoTip
          id="kb-bank-mail-address-tip"
          label={t.t("settings.bankMailFeed.address")}
          text={sCopy(ctx.locale, "mailFeed.banksHint")}
        />
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-control border border-outline-variant bg-surface-container-low px-3 py-2">
        <code class={cn(ui.mono, "break-all text-xs")} data-testid="bank-mail-address">
          {address}
        </code>
        <div class={ui.row}>
          <Button
            label={t.t("settings.bankMailFeed.copyAddress")}
            icon={<Icon name="copy" size={14} />}
            variant="primary"
            small={true}
            testId="bank-mail-copy-address"
            onClick={send(Message.ClickedCopyBankMailAddress({ address }))}
          />
          <Button
            label={t.t("settings.bankMailFeed.rotate")}
            icon={<Icon name="refresh" size={14} />}
            small={true}
            busy={panel.rotateDialog._tag === "Rotating"}
            testId="bank-mail-rotate-address"
            onClick={send(Message.ClickedAskRotateBankMail())}
          />
        </div>
      </div>
    </div>
  );
};

const viewEnabledControls = ({
  feed,
  panel,
  ctx,
  send,
}: {
  readonly feed: BankMailFeedView;
  readonly panel: Model["bankMailFeedPanel"];
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}): ReadonlyArray<Markup> => {
  const t = translator(ctx.locale);
  const addressBlock = viewReceivingAddress({ feed, panel, ctx, send });
  return [
    ...(addressBlock === null ? [] : [addressBlock]),
    <div
      class="flex flex-col gap-2 border-t border-outline-variant pt-3"
      use={(el) => el.on("focusout", send(Message.BlurredBankMailSenders()))}
    >
      <div class={ui.row}>
        <Checkbox
          id="kb-bank-mail-forwarded"
          label={t.t("settings.bankMailFeed.allowForwarded")}
          checked={panel.allowForwarded}
          native={true}
          onToggle={(checked) => send(Message.ToggledBankMailForwarded({ checked }))}
        />
        <InfoTip
          id="kb-bank-mail-forwarded-tip"
          label={t.t("settings.bankMailFeed.allowForwarded")}
          text={t.t("settings.bankMailFeed.allowForwardedHint")}
        />
      </div>
      {panel.allowForwarded && (
        <TextArea
          id="kb-bank-mail-allowed-senders"
          label={t.t("settings.bankMailFeed.allowedSenders")}
          value={panel.allowedSendersText}
          mono={true}
          placeholder="faktury@firma.cz"
          labelAction={
            <InfoTip
              id="kb-bank-mail-senders-tip"
              label={t.t("settings.bankMailFeed.allowedSenders")}
              text={t.t("settings.bankMailFeed.allowedSendersHint")}
            />
          }
          onInput={(value) => send(Message.ChangedBankMailSenders({ value }))}
        />
      )}
    </div>,
  ];
};

const viewRotateDialog = ({
  panel,
  ctx,
  send,
}: {
  readonly panel: Model["bankMailFeedPanel"];
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}): Markup | null => {
  if (panel.rotateDialog._tag !== "Confirming") return null;
  const t = translator(ctx.locale);
  return (
    <Dialog
      id="kb-rotate-bank-mail-dialog"
      title={t.t("settings.bankMailFeed.rotateTitle")}
      alert={true}
      body={[<p>{t.t("settings.bankMailFeed.rotateBody")}</p>]}
      actions={[
        <Button
          label={t.t("common.action.cancel")}
          onClick={send(Message.ClickedCancelRotateBankMail())}
        />,
        <Button
          label={t.t("settings.bankMailFeed.rotate")}
          variant="danger"
          testId="bank-mail-confirm-rotate"
          onClick={send(Message.ClickedConfirmRotateBankMail())}
        />,
      ]}
      onClose={send(Message.ClickedCancelRotateBankMail())}
    />
  );
};

export const viewBankMailFeedPanel = ({
  model,
  ctx,
  send,
  editable,
  accounts,
}: {
  readonly model: Model;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
  readonly editable: boolean;
  readonly accounts: ReadonlyArray<BankAccount>;
}): Markup | null => {
  const panel = model.bankMailFeedPanel;
  if (!editable || panel.selectedAccountId === null) return null;
  const account = Option.getOrUndefined(
    Arr.findFirst(accounts, (a) => a.id === panel.selectedAccountId),
  );
  if (account === undefined) return null;
  const t = translator(ctx.locale);
  const feeds = Remote.dataOf(model.bankMailFeeds) ?? [];
  const feed = findFeedForAccount(feeds, account.id);
  const configured = feed?.configured ?? true;
  const enabled = panel.enabled;
  const primaryAccount = Format.formatBankAccount(account) ?? Format.formatIban(account.iban);

  return (
    <Card data-testid="bank-mail-feed-panel">
      <div class={ui.spread}>
        <div class={ui.row}>
          <Icon name="mail" size={16} />
          <h2>{account.name ?? primaryAccount}</h2>
          <span class={cn(ui.small, ui.muted, ui.mono)}>{primaryAccount}</span>
          <Badge
            label={sCopy(ctx.locale, enabled ? "mailFeed.active" : "mailFeed.off")}
            tone={enabled ? "paid" : "neutral"}
          />
          {!configured && (
            <InfoTip
              id="kb-bank-mail-not-configured-tip"
              label={t.t("settings.bankMailFeed.title")}
              text={t.t("settings.bankMailFeed.notConfigured")}
            />
          )}
        </div>
        <div class={ui.row}>
          <Button
            label={sCopy(ctx.locale, enabled ? "mailFeed.disable" : "mailFeed.enable")}
            variant={enabled ? "secondary" : "primary"}
            small={true}
            disabled={!(enabled || configured)}
            testId="bank-mail-toggle-enabled"
            onClick={send(
              Message.ToggledBankMailEnabled({ bankAccountId: account.id, enabled: !enabled }),
            )}
          />
          <Button
            label=""
            ariaLabel={t.t("common.action.close")}
            icon={<Icon name="close" size={14} />}
            variant="ghost"
            small={true}
            onClick={send(Message.ClosedBankMailFeed())}
          />
        </div>
      </div>
      {feed !== undefined && enabled && viewEnabledControls({ feed, panel, ctx, send })}
      <div class="min-h-5">
        <AutosaveStatus
          state={panel.autosave}
          locale={ctx.locale}
          onRetry={send(Message.ClickedRetryBankMailFeed())}
        />
      </div>
      {viewInboundLogs({ model, ctx, send })}
      {viewRotateDialog({ panel, ctx, send })}
    </Card>
  );
};
