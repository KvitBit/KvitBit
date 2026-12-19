import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import type { InboxTab, NotificationItem } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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

function usePendingReads(
  page: InboxPage,
  tab: InboxTab,
  fetchPage: (cursor: string | null) => void,
) {
  const { state } = useStoreRemote(accountOutbox);
  const rows = state._tag === "Ready" ? state.value : undefined;
  const pending = useMemo(
    () =>
      new Set(
        Arr.flatMap(rows ?? [], (row) =>
          row.kind === "notifications.markRead" && row.state._tag !== "Blocked"
            ? [row.payload]
            : [],
        ),
      ),
    [rows],
  );
  // The outbox can shrink after either replay or discard. Reconcile with the server in both cases.
  const previous = useRef(pending);
  useEffect(() => {
    if (rows === undefined) return;
    if (Arr.some(Arr.fromIterable(previous.current), (id) => !pending.has(id))) fetchPage(null);
    previous.current = pending;
  }, [pending, rows, fetchPage]);
  if (pending.size === 0) return page;
  const items =
    tab === "unread"
      ? Arr.filter(page.items, (item) => !pending.has(item.id))
      : Arr.map(page.items, (item) => (pending.has(item.id) ? { ...item, unread: false } : item));
  return { ...page, items };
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

export function useInbox(workspaces: ReadonlyArray<WorkspaceSummary>): Inbox {
  const api = useApi();
  const { t } = useI18n();
  const overlay = useOverlay();
  const { refreshUnread } = useNotifications();
  const [tab, setTab] = useState<InboxTab>("unread");
  const { page, setPage, loading, error, setError, fetchPage } = useInboxPages(tab);

  const markRead = useMemo(
    () =>
      Effect.fn(function* (id: NotificationItem["id"] | "all") {
        const result = yield* acknowledge(api, id);
        if (result._tag === "Err") {
          setError(result.error);
          return false;
        }
        if (result.value?._tag === "Queued") {
          overlay.toast(t("common.state.waitingToSync"));
          return true;
        }
        setPage((p) => ({ ...p, items: afterRead({ tab, items: p.items, id }) }));
        refreshUnread();
        return true;
      }),
    [api, tab, overlay, t, refreshUnread, setPage, setError],
  );

  const open = useCallback(
    (item: NotificationItem) =>
      forkFeatureEffect(
        Effect.gen(function* () {
          if (item.unread) yield* markRead(item.id);
          // Unknown workspace (left or removed): the row is read, the inbox stays.
          Option.map(routeForItem({ item, workspaces }), (route) => navigate(route));
        }),
      ),
    [markRead, workspaces],
  );

  return {
    tab,
    setTab,
    page: usePendingReads(page, tab, fetchPage),
    loading,
    error,
    reload: () => fetchPage(null),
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
