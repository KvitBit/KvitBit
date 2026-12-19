import type { Page, WorkspaceId } from "@kvitbit/domain/contract";
import {
  DEFAULT_TIMEOUT,
  fromCause,
  type Remote,
  Remote as RemoteOps,
  UiError,
} from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import {
  type ApiRunner,
  type ForkReloadEffect,
  type StoreChangeFilter,
  useApi,
  useReloadSignal,
  useStoreChanges,
} from "../../runtime/api-runtime";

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

const connectPagedFeed = <A, E>({
  load,
  setState,
  fork,
  store,
}: {
  readonly load: StoreFeed<A, E>;
  readonly setState: Dispatch<SetStateAction<Remote<A>>>;
  readonly fork: ForkReloadEffect;
  readonly store: ApiRunner["store"];
}) => {
  setState((current) => RemoteOps.load(current));
  return fork(
    readPagedFeed(store, load).pipe(
      Effect.tap((value) => Effect.sync(() => setState(RemoteOps.ready(value)))),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.sync(() => setState((current) => RemoteOps.fail(current, fromCause(cause)))),
      ),
    ),
  );
};

export function usePagedFeed<A, E>(request: PagedFeedRequest<A, E>) {
  const { load } = request;
  const { store } = useApi();
  const [state, setState] = useState<Remote<A>>(RemoteOps.idle);
  const [fork, reload] = useReloadSignal();
  const filter: StoreChangeFilter = {
    workspaceId: request.workspaceId,
    collections: request.collections,
  };
  useStoreChanges({ enabled: load !== null, filter, onChange: reload });

  useEffect(() => {
    if (load === null) return;
    return connectPagedFeed({ load, setState, fork, store });
  }, [load, store, fork]);

  return { state, reload };
}
