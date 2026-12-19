/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Bell, inbox popover and System Notice bar of the app shell (ADR-0009 phase 1). State and
 * Commands live in app/notifications.ts; these views render it and send Messages.
 */
import type { NotificationView } from "@kvitbit/api-contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import type { Markup } from "../ui/html";
import { Icon } from "../ui/icons";
import { ActionButton, Button } from "../ui/kit";
import { UiButton } from "../ui/sdk";
import { cn, ui } from "../ui/styles";
import { type Translator, textOf, translator } from "./i18n";
import type { PageContext } from "./page";
import { Message, type Model } from "./root";

interface Props {
  readonly model: Model;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}

const NOTICE_TONE = {
  info: "bg-primary-container text-on-primary-container",
  warning: "bg-overdue-container text-on-overdue-container",
  critical: "bg-error text-on-error",
} as const;

/** Operator notices not dismissed in this browser session, newest server order. */
export const SystemNoticeBar = ({ model, ctx, send }: Props): Markup => {
  const t = translator(ctx.locale);
  const notices = ViewModels.visibleSystemNotices({
    notices: model.notifications.notices,
    dismissed: new Set(model.notifications.dismissed),
  });
  return (
    <div class="flex flex-col" data-slot="system-notices">
      {Arr.map(notices, (notice) => {
        const key = ViewModels.systemNoticeKey(notice);
        return (
          <section
            key={key}
            class={cn(
              // The bar renders above the chrome at the document top, so its first notice clears the top inset.
              "flex items-center justify-between gap-3 [--kb-gutter:1rem] px-safe py-2 text-sm first:pt-[calc(0.5rem+var(--kb-inset-top))] @3xl:[--kb-gutter:1.75rem]",
              NOTICE_TONE[notice.severity],
            )}
            role={notice.severity === "critical" ? "alert" : "status"}
            aria-label={t.t("notifications.systemNotice.label")}
          >
            <span class={ui.row}>
              <Icon name="alert" />
              {ViewModels.systemNoticeText({ notice, locale: ctx.locale })}
            </span>
            {notice.dismissible && (
              <Button
                label=""
                ariaLabel={t.t("notifications.systemNotice.dismiss")}
                icon={<Icon name="close" />}
                variant="ghost"
                small={true}
                onClick={send(Message.DismissedSystemNotice({ key }))}
              />
            )}
          </section>
        );
      })}
    </div>
  );
};

const InboxRow = ({
  view,
  locale,
  t,
  send,
}: {
  readonly view: NotificationView;
  readonly locale: PageContext["locale"];
  readonly t: Translator;
  readonly send: Send<Message>;
}): Markup => {
  const item = ViewModels.notificationItem(view);
  return (
    <li key={item.id}>
      <UiButton onAction={send(Message.ClickedNotification({ id: item.id }))}>
        <ActionButton
          look="notification"
          unread={item.unread}
          data-unread={item.unread ? "true" : undefined}
        >
          <span class={ui.row}>
            {item.unread && <span class="size-2 flex-none rounded-full bg-primary" />}
            <span>{textOf(t, item.title)}</span>
          </span>
          <span class={cn(ui.small, ui.muted)}>{textOf(t, item.body)}</span>
          <span class={cn(ui.small, ui.muted, ui.num)}>
            {Format.formatDateTime({ locale, instant: item.createdAt })}
          </span>
        </ActionButton>
      </UiButton>
    </li>
  );
};

const inboxBody = (
  model: Model,
  locale: PageContext["locale"],
  t: Translator,
  send: Send<Message>,
): Markup => {
  const state = model.notifications;
  const items = state.items;
  if (items._tag === "Failed") {
    return <p role="alert">{t.t("notifications.loadFailed")}</p>;
  }
  if (items._tag !== "Loaded" && items._tag !== "Refreshing") {
    return <p class={ui.muted}>…</p>;
  }
  if (items.data.length === 0) {
    return <p class={ui.muted}>{textOf(t, ViewModels.inboxEmptyText(state.tab))}</p>;
  }
  return (
    <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
      {Arr.map(items.data, (view) => (
        <InboxRow view={view} locale={locale} t={t} send={send} />
      ))}
    </ul>
  );
};

const InboxTabButton = ({
  tab,
  model,
  t,
  send,
}: {
  readonly tab: ViewModels.InboxTab;
  readonly model: Model;
  readonly t: Translator;
  readonly send: Send<Message>;
}): Markup => (
  <Button
    label={tab === "unread" ? t.t("notifications.tab.unread") : t.t("notifications.tab.all")}
    variant={model.notifications.tab === tab ? "primary" : "ghost"}
    small={true}
    onClick={send(Message.SelectedInboxTab({ tab }))}
  />
);

const Inbox = ({ model, ctx, send }: Props): Markup => {
  const t = translator(ctx.locale);
  return (
    <div
      class="absolute top-full right-0 z-40 mt-2 flex max-h-[min(480px,70dvh,calc(100dvh-var(--kb-below-header)-1.5rem-var(--kb-inset-bottom)))] w-[min(360px,calc(100vw-32px))] max-sm:right-[calc(var(--kb-gutter)+var(--kb-inset-right))] max-sm:left-[calc(var(--kb-gutter)+var(--kb-inset-left))] max-sm:w-auto flex-col gap-2 overflow-auto rounded-control border border-outline-variant bg-surface-container-lowest p-2 text-on-surface shadow-[0_8px_24px_-12px_color-mix(in_srgb,var(--md-sys-color-shadow)_40%,transparent)]"
      role="dialog"
      aria-label={t.t("notifications.title")}
      data-testid="notification-inbox"
    >
      <div class={ui.spread}>
        <strong>{t.t("notifications.title")}</strong>
        <Button
          label=""
          ariaLabel={t.t("common.action.close")}
          icon={<Icon name="close" />}
          variant="ghost"
          small={true}
          onClick={send(Message.ClosedInbox())}
        />
      </div>
      <div class={ui.spread}>
        <span class={ui.row}>
          <InboxTabButton tab="unread" model={model} t={t} send={send} />
          <InboxTabButton tab="all" model={model} t={t} send={send} />
        </span>
        <Button
          label={t.t("notifications.markAllRead")}
          variant="ghost"
          small={true}
          disabled={model.notifications.unread === 0}
          onClick={send(Message.ClickedMarkAllRead())}
        />
      </div>
      {inboxBody(model, ctx.locale, t, send)}
    </div>
  );
};

export const NotificationBell = ({ model, ctx, send }: Props): Markup => {
  const t = translator(ctx.locale);
  const count = model.notifications.unread;
  const badge = ViewModels.unreadBadge(count);
  return (
    // Below 640px the inbox anchors to the positioned header and spans its padded width.
    <div class="relative max-sm:static" data-slot="notification-bell">
      <UiButton onAction={send(Message.ToggledInbox())}>
        <ActionButton
          look="iconGhost"
          data-variant="ghost"
          aria-label={textOf(t, ViewModels.bellLabel(count))}
          aria-expanded={String(model.notifications.inboxOpen)}
          aria-haspopup="dialog"
          data-testid="notification-bell"
        >
          <Icon name="bell" />
          {badge !== undefined && (
            <span
              class="absolute -top-0.5 -right-0.5 min-w-4.5 rounded-full bg-error px-1 text-center text-xs leading-4.5 text-on-error"
              aria-hidden="true"
            >
              {badge}
            </span>
          )}
        </ActionButton>
      </UiButton>
      {model.notifications.inboxOpen && <Inbox model={model} ctx={ctx} send={send} />}
    </div>
  );
};
