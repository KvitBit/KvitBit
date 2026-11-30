import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import type { InboxTab, NotificationItem } from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navigate } from "../../navigation/routes";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../ui-effect";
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
  const { refreshUnread } = useNotifications();
  const [tab, setTab] = useState<InboxTab>("unread");
  const { page, setPage, loading, error, setError, fetchPage } = useInboxPages(tab);

  const markRead = useMemo(
    () =>
      Effect.fn(function* (id: NotificationItem["id"] | "all") {
        const result = yield* Effect.promise(() =>
          api.run((client) =>
            id === "all"
              ? Effect.asVoid(client.notifications.markAllRead())
              : client.notifications.markRead({ params: { id } }),
          ),
        );
        if (result._tag === "Err") {
          setError(result.error);
          return false;
        }
        setPage((p) => ({ ...p, items: afterRead({ tab, items: p.items, id }) }));
        refreshUnread();
        return true;
      }),
    [api, tab, refreshUnread, setPage, setError],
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
    page,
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
