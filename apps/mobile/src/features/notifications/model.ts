/**
 * Mobile-side notification state that the ui-port presenters leave to the adapter: the ETag
 * unread poll, inbox paging per tab and the workspace a tapped row opens in.
 */
import type { NotificationView, SystemNoticeView } from "@kvitbit/api-contract";
import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import {
  type InboxTab,
  type NotificationItem,
  notificationItem,
  notificationRoute,
  type Route,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";

export interface UnreadPoll {
  readonly count: number;
  readonly etag: string | null;
}

export const initialUnreadPoll: UnreadPoll = { count: 0, etag: null };

/** A 304 (no body) keeps the count; a body replaces it along with the new ETag. */
export const nextUnreadPoll = ({
  previous,
  body,
  etag,
}: {
  readonly previous: UnreadPoll;
  readonly body: { readonly count: number } | undefined;
  readonly etag: string | undefined;
}): UnreadPoll =>
  body === undefined
    ? previous
    : { count: body.count, etag: etag === undefined || etag === "" ? null : etag };

export const unreadQuery = (etag: string | null): { readonly "if-none-match"?: string } =>
  etag === null ? {} : { "if-none-match": etag };

export const inboxQuery = ({
  tab,
  cursor,
}: {
  readonly tab: InboxTab;
  readonly cursor: string | null;
}): { readonly unread: "true" | undefined; readonly cursor: string | undefined } => ({
  unread: tab === "unread" ? "true" : undefined,
  cursor: cursor ?? undefined,
});

export interface InboxPage {
  readonly items: ReadonlyArray<NotificationItem>;
  readonly nextCursor: string | null;
}

/** Appends a fetched page (or starts over when `append` is false). */
export const mergeInboxPage = ({
  current,
  page,
  append,
}: {
  readonly current: InboxPage;
  readonly page: {
    readonly items: ReadonlyArray<NotificationView>;
    readonly nextCursor: string | null;
  };
  readonly append: boolean;
}): InboxPage => {
  const fresh = Arr.map(page.items, notificationItem);
  return {
    items: append ? Arr.appendAll(current.items, fresh) : fresh,
    nextCursor: page.nextCursor,
  };
};

/** After a read in the Unread tab the row leaves the list; in All it turns read. */
export const afterRead = ({
  tab,
  items,
  id,
}: {
  readonly tab: InboxTab;
  readonly items: ReadonlyArray<NotificationItem>;
  readonly id: NotificationItem["id"] | "all";
}): ReadonlyArray<NotificationItem> =>
  tab === "unread"
    ? Arr.filter(items, (item) => id !== "all" && item.id !== id)
    : Arr.map(items, (item) =>
        id === "all" || item.id === id ? { ...item, unread: false } : item,
      );

/** The route a tapped row opens, or None when the user no longer belongs to its workspace. */
export const routeForItem = ({
  item,
  workspaces,
}: {
  readonly item: NotificationItem;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
}): Option.Option<Route> =>
  Option.map(
    Arr.findFirst(workspaces, (w) => w.id === item.workspaceId),
    (w) => notificationRoute({ target: item.target, ws: w.slug }),
  );

export const workspaceName = ({
  item,
  workspaces,
}: {
  readonly item: NotificationItem;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
}): Option.Option<string> =>
  Option.map(
    Arr.findFirst(workspaces, (w) => w.id === item.workspaceId),
    (w) => w.name,
  );

export const withDismissed = ({
  dismissed,
  key,
}: {
  readonly dismissed: ReadonlySet<string>;
  readonly key: string;
}): ReadonlySet<string> => new Set([...dismissed, key]);

export const INBOX_HREF = "/notifications";

export const noticeTone = (
  severity: (typeof SystemNoticeView.Type)["severity"],
): "info" | "warning" | "error" => (severity === "critical" ? "error" : severity);
