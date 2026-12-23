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
import {
  type AckState,
  type InboxPage,
  inboxQuery,
  mergeInboxPage,
  type OutboxReads,
  reconcileAcks,
  routeForItem,
  withAcks,
} from "./model";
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

const NO_READS: OutboxReads = new Map();
const NO_ACKS: AckState = { local: new Set(), handedOff: new Set() };

// Blocked reads no longer hold the row: the Sync screen surfaces them for Retry or Discard.
const outboxReads = (rows: ReadonlyArray<Intent>): OutboxReads =>
  new Map(
    Arr.flatMap(rows, (row) =>
      row.kind === "notifications.markRead" &&
      row.state._tag !== "Blocked" &&
      Predicate.isString(row.payload)
        ? [[row.payload, { sending: row.state._tag === "InFlight" }] as const]
        : [],
    ),
  );

/** Owns the inbox's read acknowledgements and folds queued ones in from the account outbox. */
function useAcks(refreshUnread: () => void) {
  const { state } = useStoreRemote(accountOutbox);
  const reads = useMemo(
    () => (state._tag === "Ready" ? outboxReads(state.value) : undefined),
    [state],
  );
  const [acks, setAcks] = useState(NO_ACKS);
  const latest = useRef(acks);
  latest.current = acks;
  const previous = useRef(NO_READS);
  useEffect(() => {
    if (reads === undefined) return;
    const before = previous.current;
    previous.current = reads;
    const { settled } = reconcileAcks({ acks: latest.current, previous: before, current: reads });
    setAcks((current) => reconcileAcks({ acks: current, previous: before, current: reads }).acks);
    if (settled.length > 0) refreshUnread();
  }, [reads, refreshUnread]);
  const acked = useMemo(
    () => new Set([...acks.local, ...(reads ?? NO_READS).keys()]),
    [acks, reads],
  );
  return { acked, setAcks };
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
  return { page, loading, error, setError, fetchPage };
}

interface MarkReadContext {
  readonly api: ApiRunner;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly waitingText: string;
  readonly refreshUnread: () => void;
  readonly setAcks: Dispatch<SetStateAction<AckState>>;
  readonly setError: Dispatch<SetStateAction<UiError | null>>;
}

const editAcks =
  (ids: ReadonlyArray<string>, add: boolean, handOff = false) =>
  (acks: AckState): AckState => {
    const local = new Set(acks.local);
    const handedOff = new Set(acks.handedOff);
    for (const id of ids) {
      if (add) local.add(id);
      else local.delete(id);
      if (handOff) handedOff.add(id);
    }
    return { local, handedOff };
  };

const runMarkRead = Effect.fn("Inbox.markRead")(function* (
  ctx: MarkReadContext,
  target: { readonly id: NotificationItem["id"] | "all"; readonly ids: ReadonlyArray<string> },
) {
  ctx.setAcks(editAcks(target.ids, true));
  const result = yield* acknowledge(ctx.api, target.id);
  if (result._tag === "Err") {
    ctx.setAcks(editAcks(target.ids, false));
    ctx.setError(result.error);
    return false;
  }
  if (result.value?._tag === "Queued") {
    ctx.setAcks(editAcks(target.ids, true, true));
    ctx.overlay.toast(ctx.waitingText);
    return true;
  }
  ctx.refreshUnread();
  return true;
});

export function useInbox(workspaces: ReadonlyArray<WorkspaceSummary>): Inbox {
  const api = useApi();
  const { t } = useI18n();
  const overlay = useOverlay();
  const { refreshUnread } = useNotifications();
  const [tab, setTab] = useState<InboxTab>("unread");
  const { page, loading, error, setError, fetchPage } = useInboxPages(tab);
  const { acked, setAcks } = useAcks(refreshUnread);
  const pageRef = useRef(page);
  pageRef.current = page;

  const waitingText = t("common.state.waitingToSync");
  const markRead = useCallback(
    (id: NotificationItem["id"] | "all") => {
      const ids =
        id === "all"
          ? Arr.flatMap(pageRef.current.items, (item) => (item.unread ? [item.id] : []))
          : [id];
      return runMarkRead(
        { api, overlay, waitingText, refreshUnread, setAcks, setError },
        { id, ids },
      );
    },
    [api, overlay, waitingText, refreshUnread, setAcks, setError],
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

  const shown = useMemo(() => withAcks({ tab, page, acked }), [tab, page, acked]);
  return {
    tab,
    setTab,
    page: shown,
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
