import { expect, test } from "bun:test";
import { Remote, UiError } from "@kvitbit/ui-port/api";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import type { LocalChange } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { act, createElement } from "react";
import { makeApiRunner } from "../runtime/api-client-runtime";
import { ApiContext, type ApiRunner, useScopedStoreRemote } from "../runtime/api-context";
import { clientRoot, waitForRender } from "../testing/client-root";
import { usePullRefresh } from "./use-pull-refresh";

const root = clientRoot();
const workspaceId = "0193a0b0-0000-7000-8000-0000000000bb";
const pending = () => Deferred.makeUnsafe<string, UiError>();

interface Frame extends ReturnType<typeof usePullRefresh> {
  readonly state: Remote<string>;
}

function useProbe({
  call,
  frames,
}: {
  readonly call: () => Effect.Effect<string, UiError>;
  readonly frames: Frame[];
}) {
  const { state, reload } = useScopedStoreRemote({ call, workspaceId, collections: ["contacts"] });
  const control = usePullRefresh({ onRefresh: reload, refreshing: Remote.isBusy(state) });
  frames.push({ state, ...control });
  return null;
}

test("only pulls show the spinner, including a retry with stale data", async () => {
  const base = makeApiRunner("https://kvitbit.test", sessionCookie, () => "en");
  const listeners = new Set<(change: LocalChange) => void>();
  const runner: ApiRunner = {
    ...base,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  let read = pending();
  const call = () => Deferred.await(read);
  const frames: Frame[] = [];
  const current = () => frames.at(-1);
  const settle = async (fail = false) => {
    await act(async () => {
      await Effect.runPromise(
        fail ? Deferred.fail(read, UiError.offline) : Deferred.succeed(read, "row"),
      );
    });
    await waitForRender({
      check: () =>
        current()?.state._tag === (fail ? "Failed" : "Ready") &&
        !Remote.isBusy(current()?.state ?? Remote.idle),
      attempts: 50,
    });
    expect(current()?.refreshing).toBe(false);
    read = pending();
  };
  const sync = () => {
    for (const listener of listeners) {
      listener({
        _tag: "Cache",
        scope: { _tag: "Workspace", userId: "user", workspaceId },
        collections: ["contacts"],
      });
    }
  };

  try {
    await root.render(
      <ApiContext.Provider value={runner}>
        {createElement(useProbe, { call, frames })}
      </ApiContext.Provider>,
    );
    await settle();
    await act(sync);
    // Change-triggered revalidation is quiet (ADR 0018): the row stays Ready while it re-reads.
    expect(current()?.state._tag).toBe("Ready");
    expect(Remote.isBusy(current()?.state ?? Remote.idle)).toBe(false);
    await settle();
    expect(Arr.some(frames, (frame) => frame.refreshing)).toBe(false);

    await act(() => current()?.onRefresh());
    expect(current()?.refreshing).toBe(true);
    await settle(true);
    await act(() => current()?.onRefresh());
    expect(current()?.state._tag).toBe("Loading");
    expect(current()?.refreshing).toBe(true);
    await settle();
    await act(sync);
    expect(current()?.refreshing).toBe(false);
    await settle();
  } finally {
    await root.render(null);
    await base.dispose();
  }
});
