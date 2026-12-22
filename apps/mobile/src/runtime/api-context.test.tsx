import { describe, expect, test } from "bun:test";
import { WorkspaceId } from "@kvitbit/domain/contract";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import type { LocalChange } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { act } from "react";
import { clientRoot, waitForRender } from "../testing/client-root";
import { ScopedStoreProbe } from "../testing/test-probes";
import { makeSessionApiRunner } from "./api-client-runtime";
import { ApiContext, type ApiRunner, type StoreRemoteHandle } from "./api-context";

interface RecordStub {
  readonly id: string;
  readonly revision: number;
  readonly label: string;
}

const WS = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");

describe("useScopedStoreRemote", () => {
  const root = clientRoot();

  test("preserves set() against an in-flight read and refuses lower-revision cache regressions", async () => {
    const base = makeSessionApiRunner({
      origin: "http://127.0.0.1:1",
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "u1",
      ephemeral: true,
    });
    const listeners = new Set<(change: LocalChange) => void>();
    const reads: Array<Deferred.Deferred<RecordStub>> = [];
    const runner: ApiRunner = {
      ...base,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const nextRead = () =>
      Effect.suspend(() => {
        const deferred = Deferred.makeUnsafe<RecordStub>();
        reads.push(deferred);
        return Deferred.await(deferred);
      });
    const resolveRead = (index: number, value: RecordStub) => {
      const target = reads[index];
      if (target !== undefined) Deferred.succeed(target, value).pipe(Effect.runSync);
    };
    let latest: StoreRemoteHandle<RecordStub, never> | undefined;
    const emitCache = () =>
      act(() => {
        for (const listener of listeners) {
          listener({
            _tag: "Cache",
            scope: { _tag: "Workspace", userId: "u1", workspaceId: WS },
            collections: ["bankMovements"],
          });
        }
      });

    try {
      await root.render(
        <ApiContext.Provider value={runner}>
          <ScopedStoreProbe
            workspaceId={WS}
            call={nextRead}
            sink={(handle) => {
              latest = handle;
            }}
          />
        </ApiContext.Provider>,
      );
      await waitForRender({ check: () => reads.length === 1, attempts: 100 });
      resolveRead(0, { id: "m1", revision: 2, label: "unmatched" });
      await waitForRender({
        check: () => latest?.state._tag === "Ready" && latest.state.value.revision === 2,
        attempts: 100,
      });

      // Start a reload, then call set(rev 3) while that read is still in flight.
      await emitCache();
      await waitForRender({ check: () => reads.length === 2, attempts: 100 });
      await act(() => {
        latest?.set({ id: "m1", revision: 3, label: "ignored" });
      });
      resolveRead(1, { id: "m1", revision: 2, label: "unmatched" });
      await Effect.runPromise(Effect.sleep("20 millis"));
      expect(latest?.state._tag === "Ready" ? latest.state.value : null).toEqual({
        id: "m1",
        revision: 3,
        label: "ignored",
      });

      // A later Cache reload returning stale rev 2 must not regress rev 3.
      await emitCache();
      await waitForRender({ check: () => reads.length === 3, attempts: 100 });
      resolveRead(2, { id: "m1", revision: 2, label: "unmatched" });
      await Effect.runPromise(Effect.sleep("20 millis"));
      expect(latest?.state._tag === "Ready" ? latest.state.value : null).toEqual({
        id: "m1",
        revision: 3,
        label: "ignored",
      });

      // Equal revision (bookkeeping update) and higher revision both apply cleanly.
      await emitCache();
      await waitForRender({ check: () => reads.length === 4, attempts: 100 });
      resolveRead(3, { id: "m1", revision: 3, label: "ignored-updated" });
      await waitForRender({
        check: () =>
          latest?.state._tag === "Ready" && latest.state.value.label === "ignored-updated",
        attempts: 100,
      });

      await emitCache();
      await waitForRender({ check: () => reads.length === 5, attempts: 100 });
      resolveRead(4, { id: "m1", revision: 4, label: "reopened" });
      await waitForRender({
        check: () => latest?.state._tag === "Ready" && latest.state.value.revision === 4,
        attempts: 100,
      });
    } finally {
      await root.render(null);
      await base.dispose();
    }
  });

  test("store changes revalidate quietly and skip Outbox notices for other collections", async () => {
    const base = makeSessionApiRunner({
      origin: "http://127.0.0.1:1",
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "u1",
      ephemeral: true,
    });
    const listeners = new Set<(change: LocalChange) => void>();
    let reads = 0;
    let value: RecordStub = { id: "m1", revision: 1, label: "first" };
    const runner: ApiRunner = {
      ...base,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const call = () =>
      Effect.sync(() => {
        reads += 1;
        return { ...value };
      });
    const states: Array<StoreRemoteHandle<RecordStub, never>["state"]> = [];
    let latest: StoreRemoteHandle<RecordStub, never> | undefined;
    const emit = (change: LocalChange) =>
      act(() => {
        for (const listener of listeners) listener(change);
      });
    const scope = { _tag: "Workspace", userId: "u1", workspaceId: WS } as const;

    try {
      await root.render(
        <ApiContext.Provider value={runner}>
          <ScopedStoreProbe
            workspaceId={WS}
            call={call}
            sink={(handle) => {
              latest = handle;
              states.push(handle.state);
            }}
          />
        </ApiContext.Provider>,
      );
      await waitForRender({ check: () => latest?.state._tag === "Ready", attempts: 100 });
      const ready = latest?.state;
      states.length = 0;

      // An Outbox notice naming only other collections does not re-read.
      await emit({ _tag: "Outbox", scope, collections: ["contacts"] });
      await Effect.runPromise(Effect.sleep("20 millis"));
      expect(reads).toBe(1);

      // A matching notice with an unchanged reply keeps the same state and never shows loading.
      await emit({ _tag: "Outbox", scope, collections: ["bankMovements"] });
      await waitForRender({ check: () => reads === 2, attempts: 100 });
      await Effect.runPromise(Effect.sleep("20 millis"));
      expect(latest?.state).toBe(ready);
      expect(Arr.every(states, (state) => state === ready)).toBe(true);

      // A changed reply lands without a refreshing frame.
      value = { id: "m1", revision: 2, label: "second" };
      await emit({ _tag: "Cache", scope, collections: ["bankMovements"] });
      await waitForRender({
        check: () => latest?.state._tag === "Ready" && latest.state.value.revision === 2,
        attempts: 100,
      });
      expect(Arr.some(states, (state) => state._tag === "Ready" && state.refreshing)).toBe(false);

      // An explicit reload still shows its refresh.
      await act(() => latest?.reload());
      await waitForRender({ check: () => reads === 4, attempts: 100 });
      expect(Arr.some(states, (state) => state._tag === "Ready" && state.refreshing)).toBe(true);
    } finally {
      await root.render(null);
      await base.dispose();
    }
  });
});
