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

/**
 * Read state is monotone: a row is read when the server says so, this screen acknowledged it, or
 * a queued `notifications.markRead` holds it. Unread drops acknowledged rows; All shows them read.
 */
export const withAcks = ({
  tab,
  page,
  acked,
}: {
  readonly tab: InboxTab;
  readonly page: InboxPage;
  readonly acked: ReadonlySet<string>;
}): InboxPage => {
  if (acked.size === 0) return page;
  const items =
    tab === "unread"
      ? Arr.filter(page.items, (item) => !acked.has(item.id))
      : Arr.map(page.items, (item) =>
          item.unread && acked.has(item.id) ? { ...item, unread: false } : item,
        );
  return { ...page, items };
};

/** Queued read acknowledgements by notification id, with whether each is being sent now. */
export type OutboxReads = ReadonlyMap<string, { readonly sending: boolean }>;

export interface AckState {
  /** Acknowledgements this screen owns: optimistic, confirmed, or settled from the outbox. */
  readonly local: ReadonlySet<string>;
  /** Queued acknowledgements the outbox has not shown yet; `local` covers them until it does. */
  readonly handedOff: ReadonlySet<string>;
}

/**
 * Folds an outbox snapshot into the screen's acknowledgements. A handed-off read moves to the
 * outbox once it appears there. A read that leaves the outbox while sending was confirmed and stays
 * acknowledged; one that leaves while waiting was discarded, so its row turns unread again.
 */
export const reconcileAcks = ({
  acks,
  previous,
  current,
}: {
  readonly acks: AckState;
  readonly previous: OutboxReads;
  readonly current: OutboxReads;
}): { readonly acks: AckState; readonly settled: ReadonlyArray<string> } => {
  const shown = Arr.filter(Arr.fromIterable(acks.handedOff), (id) => current.has(id));
  const settled = Arr.filter(
    Arr.fromIterable(previous.entries()),
    ([id, read]) => read.sending && !current.has(id) && !acks.local.has(id),
  );
  if (shown.length === 0 && settled.length === 0) return { acks, settled: [] };
  const local = new Set(acks.local);
  const handedOff = new Set(acks.handedOff);
  for (const id of shown) {
    local.delete(id);
    handedOff.delete(id);
  }
  for (const [id] of settled) local.add(id);
  return { acks: { local, handedOff }, settled: Arr.map(settled, ([id]) => id) };
};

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
