import type { Page } from "@kvitbit/domain/contract";
import {
  DEFAULT_TIMEOUT,
  fromCause,
  type Remote,
  Remote as RemoteOps,
  UiError,
} from "@kvitbit/ui-port/api";
import type { LocalStoreShape } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { useEffect, useState } from "react";
import { useApi, useReloadSignal } from "../../runtime/api-runtime";
import { runFeatureCallback } from "../ui-effect";

// A scan may take longer than a single request. Time out each read independently.
export const feedRequest = Effect.timeout(DEFAULT_TIMEOUT);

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

export function usePagedFeed<A, E>(load: ((store: LocalStoreShape) => Effect.Effect<A, E>) | null) {
  const { store } = useApi();
  const [state, setState] = useState<Remote<A>>(RemoteOps.idle);
  const [signal, reload] = useReloadSignal();

  useEffect(() => {
    if (load === null || signal.aborted) return;
    let cancelled = false;
    setState((current) => RemoteOps.load(current));

    const scan = Effect.gen(function* () {
      const localStore = yield* Effect.promise(() => store(Effect.succeed));
      if (localStore._tag === "Err") return yield* Effect.fail(localStore.error);
      return yield* load(localStore.value);
    });
    const interrupt = runFeatureCallback({
      effect: scan,
      onExit: (exit) => {
        if (cancelled || signal.aborted) return;
        setState((current) =>
          Exit.isSuccess(exit)
            ? RemoteOps.ready(exit.value)
            : RemoteOps.fail(current, fromCause(exit.cause)),
        );
      },
    });

    return () => {
      cancelled = true;
      interrupt();
    };
  }, [load, store, signal]);

  return { state, reload };
}
