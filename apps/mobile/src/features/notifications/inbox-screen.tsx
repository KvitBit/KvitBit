import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import { formatInstantDate } from "@kvitbit/ui-port/format";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import { type InboxTab, inboxEmptyText, type NotificationItem } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as React from "react";
import { useCallback } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  ListRow,
  ListSkeleton,
  Screen,
  SegmentedChoice,
} from "../../ui";
import { EditReminders } from "../shared/edit-reminders";
import { PendingWrites } from "../shared/pending-writes";
import { workspaceName } from "./model";
import { type Inbox, useInbox } from "./use-inbox";

const listMine = (api: OnlineClient) => api.myWorkspaces.listMine();

export function InboxScreen() {
  const { state } = useSession();
  const workspaces = useRemote(listMine);
  const all = workspaces.state._tag === "Ready" ? workspaces.state.value : [];
  const inbox = useInbox(all);
  return (
    <InboxView
      inbox={inbox}
      workspaces={all}
      reminders={
        state.status === "signed-in"
          ? Arr.map(all, (workspace) => (
              <React.Fragment key={state.user.id + workspace.id}>
                <EditReminders workspace={workspace} />
                <PendingWrites inbox workspaceId={workspace.id} />
              </React.Fragment>
            ))
          : null
      }
    />
  );
}

function InboxRow(props: {
  readonly item: NotificationItem;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly onOpen: (item: NotificationItem) => void;
}) {
  const { locale, t, text } = useI18n();
  const { item } = props;
  const ws = Option.getOrElse(workspaceName({ item, workspaces: props.workspaces }), () =>
    t("notifications.unknownWorkspace"),
  );
  return (
    <ListRow
      title={text(item.title)}
      subtitle={`${text(item.body)}\n${ws}`}
      trailing={formatInstantDate({ locale, instant: item.createdAt })}
      badge={item.unread ? <Badge tone="info" label={t("notifications.tab.unread")} /> : undefined}
      onPress={() => props.onOpen(item)}
      chevron
    />
  );
}

function InboxBody(props: {
  readonly inbox: Inbox;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
}) {
  const { t, text } = useI18n();
  const { inbox } = props;
  const { items, nextCursor } = inbox.page;
  if (items.length === 0 && nextCursor === null) {
    if (inbox.loading)
      return <ListSkeleton rows={4} showLeading={false} label={t("common.state.loading")} />;
    if (inbox.error !== null) return null;
    return <EmptyState title={text(inboxEmptyText(inbox.tab))} />;
  }
  return (
    <>
      {Arr.map(items, (item) => (
        <InboxRow key={item.id} item={item} workspaces={props.workspaces} onOpen={inbox.open} />
      ))}
      {nextCursor !== null && (
        <Button
          kind="text"
          label={t("notifications.loadMore")}
          busy={inbox.loading}
          onPress={inbox.loadMore}
        />
      )}
    </>
  );
}

function InboxView(props: {
  readonly reminders?: import("react").ReactNode;
  readonly inbox: Inbox;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
}) {
  const { t } = useI18n();
  const { inbox } = props;
  const onChange = useCallback((tab: InboxTab) => inbox.setTab(tab), [inbox]);
  const hasUnread = Arr.some(inbox.page.items, (i) => i.unread);
  return (
    <Screen
      maxWidth="default"
      title={t("notifications.title")}
      back
      onRefresh={inbox.reload}
      actions={
        <Button
          kind="text"
          label={t("notifications.markAllRead")}
          disabled={!hasUnread}
          onPress={inbox.markAllRead}
        />
      }
    >
      <SegmentedChoice<InboxTab>
        value={inbox.tab}
        onChange={onChange}
        choices={[
          { value: "unread", label: t("notifications.tab.unread") },
          { value: "all", label: t("notifications.tab.all") },
        ]}
      />
      {inbox.error !== null && (
        <Banner
          tone="error"
          text={t("notifications.loadFailed")}
          action={{ label: t("common.action.retry"), onPress: inbox.reload }}
        />
      )}
      <PendingWrites />
      {props.reminders}
      <InboxBody inbox={inbox} workspaces={props.workspaces} />
    </Screen>
  );
}
