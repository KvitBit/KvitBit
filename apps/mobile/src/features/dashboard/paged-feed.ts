import type { Page, WorkspaceId } from "@kvitbit/domain/contract";
import {
  DEFAULT_TIMEOUT,
  fromCause,
  type Remote,
  Remote as RemoteOps,
  UiError,
} from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import {
  type ApiRunner,
  type StoreChangeFilter,
  useApi,
  useReloadSignal,
  useStoreChanges,
} from "../../runtime/api-runtime";
import { runFeatureCallback } from "../ui-effect";

// A scan may take longer than a single request. Time out each read independently.
export const feedRequest = Effect.timeout(DEFAULT_TIMEOUT);

export interface PagedFeedRequest<A, E> {
  readonly load: ((store: LocalStoreService) => Effect.Effect<A, E>) | null;
  readonly workspaceId?: WorkspaceId;
  readonly collections?: StoreChangeFilter["collections"];
}

export const scanFeedPages = Effect.fn("scanFeedPages")(function* <A, E, F>({
  fetchPage,
  visit,
}: {
  readonly fetchPage: (cursor: string | null) => Effect.Effect<Page<A>, E>;
  readonly visit: (items: ReadonlyArray<A>) => Effect.Effect<boolean, F>;
}) {
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: Page<A> = yield* feedRequest(fetchPage(cursor));
    if ((yield* visit(page.items)) === false) return;
    cursor = page.nextCursor;
    if (cursor !== null) {
      if (seenCursors.has(cursor)) return yield* Effect.fail(UiError.unexpected());
      seenCursors.add(cursor);
    }
  } while (cursor !== null);
});

type StoreFeed<A, E> = (store: LocalStoreService) => Effect.Effect<A, E>;

const readPagedFeed = <A, E>(
  store: ApiRunner["store"],
  load: StoreFeed<A, E>,
): Effect.Effect<A, E | UiError> =>
  Effect.gen(function* () {
    const localStore = yield* Effect.promise(() => store(Effect.succeed));
    if (localStore._tag === "Err") return yield* Effect.fail(localStore.error);
    return yield* load(localStore.value);
  });

const publishPagedFeed = <A, E>(
  setState: Dispatch<SetStateAction<Remote<A>>>,
  exit: Exit.Exit<A, E | UiError>,
) =>
  setState((current) =>
    Exit.isSuccess(exit)
      ? RemoteOps.ready(exit.value)
      : RemoteOps.fail(current, fromCause(exit.cause)),
  );

const connectPagedFeed = <A, E>({
  load,
  setState,
  signal,
  store,
}: {
  readonly load: StoreFeed<A, E>;
  readonly setState: Dispatch<SetStateAction<Remote<A>>>;
  readonly signal: AbortSignal;
  readonly store: ApiRunner["store"];
}) => {
  let live = true;
  setState((current) => RemoteOps.load(current));
  const interrupt = runFeatureCallback({
    effect: readPagedFeed(store, load),
    onExit: (exit) => {
      if (live && !signal.aborted) publishPagedFeed(setState, exit);
    },
  });
  return () => {
    live = false;
    interrupt();
  };
};

export function usePagedFeed<A, E>(request: PagedFeedRequest<A, E>) {
  const { load } = request;
  const { store } = useApi();
  const [state, setState] = useState<Remote<A>>(RemoteOps.idle);
  const [signal, reload] = useReloadSignal();
  const filter: StoreChangeFilter = {
    workspaceId: request.workspaceId,
    collections: request.collections,
  };
  useStoreChanges({ enabled: load !== null, filter, onChange: reload });

  useEffect(() => {
    if (load === null || signal.aborted) return;
    return connectPagedFeed({ load, setState, signal, store });
  }, [load, store, signal]);

  return { state, reload };
}
