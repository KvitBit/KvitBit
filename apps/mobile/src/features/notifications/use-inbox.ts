import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import type { Intent, LocalStoreService } from "@kvitbit/ui-port/local";
import type { InboxTab, NotificationItem } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { type ApiRunner, useApi, useStoreRemote } from "../../runtime/api-runtime";
import { useOverlay } from "../../ui";
import { queueableWrite } from "../shared/queueable-write";
import { forkFeatureEffect } from "../shared/ui-effect";
import { afterRead, type InboxPage, inboxQuery, mergeInboxPage, routeForItem } from "./model";
import { useNotifications } from "./notifications-context";

const emptyPage: InboxPage = { items: [], nextCursor: null };

export interface Inbox {
  readonly tab: InboxTab;
  readonly setTab: (tab: InboxTab) => void;
  readonly page: InboxPage;
  readonly loading: boolean;
  readonly error: UiError | null;
  readonly reload: () => void;
  readonly loadMore: () => void;
  readonly markAllRead: () => void;
  readonly open: (item: NotificationItem) => void;
}

const accountOutbox = (store: LocalStoreService) => store.outbox({ _tag: "Account" });

const pendingMarkReadIds = (rows: ReadonlyArray<Intent> | undefined): ReadonlySet<string> =>
  new Set(
    Arr.flatMap(rows ?? [], (row) =>
      row.kind === "notifications.markRead" &&
      row.state._tag !== "Blocked" &&
      Predicate.isString(row.payload)
        ? [row.payload]
        : [],
    ),
  );

const overlayPendingReads = (
  page: InboxPage,
  tab: InboxTab,
  pending: ReadonlySet<string>,
): InboxPage => {
  if (pending.size === 0) return page;
  const items =
    tab === "unread"
      ? Arr.filter(page.items, (item) => !pending.has(item.id))
      : Arr.map(page.items, (item) => (pending.has(item.id) ? { ...item, unread: false } : item));
  return { ...page, items };
};

const hasExternalRemoval = (
  previous: ReadonlySet<string>,
  current: ReadonlySet<string>,
  handled: ReadonlySet<string>,
): boolean => Arr.some(Arr.fromIterable(previous), (id) => !(current.has(id) || handled.has(id)));

function usePendingReads(
  page: InboxPage,
  tab: InboxTab,
  fetchPage: (cursor: string | null) => void,
  locallyHandled: { readonly current: Set<string> },
) {
  const { state } = useStoreRemote(accountOutbox);
  const rows = state._tag === "Ready" ? state.value : undefined;
  const pending = useMemo(() => pendingMarkReadIds(rows), [rows]);
  // Reconcile when a queued read leaves the outbox externally (background replay or discard),
  // but skip reloads for reads already applied optimistically by this screen.
  const previous = useRef(pending);
  useEffect(() => {
    if (rows === undefined) return;
    if (hasExternalRemoval(previous.current, pending, locallyHandled.current)) fetchPage(null);
    previous.current = pending;
  }, [pending, rows, fetchPage, locallyHandled]);
  return overlayPendingReads(page, tab, pending);
}

function useInboxPages(tab: InboxTab) {
  const api = useApi();
  const [page, setPage] = useState(emptyPage);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const generation = useRef(0);
  const fetchPage = useCallback(
    (cursor: string | null) => {
      const mine = cursor === null ? ++generation.current : generation.current;
      setLoading(true);
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() =>
            api.run((client) => client.notifications.list({ query: inboxQuery({ tab, cursor }) })),
          );
          if (mine !== generation.current) return;
          setLoading(false);
          if (result._tag === "Err") return setError(result.error);
          setError(null);
          setPage((current) =>
            mergeInboxPage({ current, page: result.value, append: cursor !== null }),
          );
        }),
      );
    },
    [api, tab],
  );
  useEffect(() => {
    setPage(emptyPage);
    fetchPage(null);
  }, [fetchPage]);
  return { page, setPage, loading, error, setError, fetchPage };
}

const restoreUnreadItem = (
  items: ReadonlyArray<NotificationItem>,
  tab: InboxTab,
  original: NotificationItem,
  index: number,
): ReadonlyArray<NotificationItem> => {
  if (tab === "all") {
    return Arr.map(items, (item) => (item.id === original.id ? { ...item, unread: true } : item));
  }
  if (Arr.some(items, (item) => item.id === original.id)) return items;
  const at = Math.min(Math.max(0, index), items.length);
  return [...items.slice(0, at), original, ...items.slice(at)];
};

interface MarkReadContext {
  readonly api: ApiRunner;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly waitingText: string;
  readonly refreshUnread: () => void;
  readonly setPage: Dispatch<SetStateAction<InboxPage>>;
  readonly setError: Dispatch<SetStateAction<UiError | null>>;
  readonly pageRef: { readonly current: InboxPage };
  readonly tabRef: { readonly current: InboxTab };
  readonly locallyHandled: { readonly current: Set<string> };
}

const captureOptimisticRead = (ctx: MarkReadContext, id: NotificationItem["id"] | "all") => {
  const startTab = ctx.tabRef.current;
  if (id === "all") return { startTab, index: -1, item: undefined };
  const index = Option.getOrElse(
    Arr.findFirstIndex(ctx.pageRef.current.items, (row) => row.id === id),
    () => -1,
  );
  const item = index >= 0 ? ctx.pageRef.current.items[index] : undefined;
  ctx.locallyHandled.current.add(id);
  ctx.setPage((p) => ({ ...p, items: afterRead({ tab: startTab, items: p.items, id }) }));
  return { startTab, index, item };
};

const rollbackOptimisticRead = (
  ctx: MarkReadContext,
  id: NotificationItem["id"] | "all",
  saved: ReturnType<typeof captureOptimisticRead>,
) => {
  if (id === "all") return;
  ctx.locallyHandled.current.delete(id);
  if (saved.item === undefined || ctx.tabRef.current !== saved.startTab) return;
  const original = saved.item;
  ctx.setPage((p) => ({
    ...p,
    items: restoreUnreadItem(p.items, saved.startTab, original, saved.index),
  }));
};

const runMarkRead = Effect.fn("Inbox.markRead")(function* (
  ctx: MarkReadContext,
  id: NotificationItem["id"] | "all",
) {
  const saved = captureOptimisticRead(ctx, id);
  const result = yield* acknowledge(ctx.api, id);
  if (result._tag === "Err") {
    rollbackOptimisticRead(ctx, id, saved);
    ctx.setError(result.error);
    return false;
  }
  if (result.value?._tag === "Queued") {
    if (id !== "all") ctx.locallyHandled.current.delete(id);
    ctx.overlay.toast(ctx.waitingText);
    return true;
  }
  ctx.setPage((p) => ({ ...p, items: afterRead({ tab: ctx.tabRef.current, items: p.items, id }) }));
  ctx.refreshUnread();
  return true;
});

export function useInbox(workspaces: ReadonlyArray<WorkspaceSummary>): Inbox {
  const api = useApi();
  const { t } = useI18n();
  const overlay = useOverlay();
  const { refreshUnread } = useNotifications();
  const [tab, setTabState] = useState<InboxTab>("unread");
  const { page, setPage, loading, error, setError, fetchPage } = useInboxPages(tab);
  const locallyHandled = useRef(new Set<string>());
  const pageRef = useRef(page);
  pageRef.current = page;
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const setTab = useCallback((next: InboxTab) => {
    locallyHandled.current.clear();
    setTabState(next);
  }, []);

  const waitingText = t("common.state.waitingToSync");
  const markRead = useCallback(
    (id: NotificationItem["id"] | "all") =>
      runMarkRead(
        {
          api,
          overlay,
          waitingText,
          refreshUnread,
          setPage,
          setError,
          pageRef,
          tabRef,
          locallyHandled,
        },
        id,
      ),
    [api, overlay, waitingText, refreshUnread, setPage, setError],
  );

  const open = useCallback(
    (item: NotificationItem) =>
      forkFeatureEffect(
        Effect.gen(function* () {
          if (item.unread) yield* Effect.forkDetach(markRead(item.id), { startImmediately: true });
          // Unknown workspace (left or removed): the row is read, the inbox stays.
          Option.map(routeForItem({ item, workspaces }), (route) => navigate(route));
        }),
      ),
    [markRead, workspaces],
  );

  return {
    tab,
    setTab,
    page: usePendingReads(page, tab, fetchPage, locallyHandled),
    loading,
    error,
    reload: () => {
      locallyHandled.current.clear();
      fetchPage(null);
    },
    loadMore: () => {
      if (page.nextCursor !== null) fetchPage(page.nextCursor);
    },
    markAllRead: () => forkFeatureEffect(markRead("all")),
    open,
  };
}

const acknowledge = Effect.fn("Inbox.acknowledge")(function* (
  api: ApiRunner,
  id: NotificationItem["id"] | "all",
) {
  if (id === "all")
    return yield* Effect.promise(() =>
      api.run((client) => Effect.asVoid(client.notifications.markAllRead())),
    );
  return yield* Effect.promise(() =>
    api.store((store) =>
      store.write("notifications.markRead", { id }).pipe(Effect.flatMap(queueableWrite)),
    ),
  );
});
