import type { ExpenseId, WorkspaceSummary } from "@kvitbit/domain/contract";
import { idempotencyHeaders, UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTransfer } from "../../platform/transfer";
import { useApi } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import { useWorkspace } from "../../workspace/workspace-provider";
import { runFeatureEffect } from "../shared/ui-effect";
import {
  type CaptureAccess,
  type CaptureNetwork,
  type CaptureQueueSummary,
  type CaptureScope,
  mayCapture,
  type RejectedReceipt,
  summarizeCaptureJobs,
} from "./capture-queue";
import { type CaptureQueueInstance, useCaptureQueue } from "./capture-queue-instance";
import { decodeExpenseDetail } from "./model";

const EMPTY_SUMMARY: CaptureQueueSummary = { pendingCount: 0, blockedCount: 0, hasBlocked: false };

export function useCaptureAccess() {
  const { workspace, workspaces } = useWorkspace();
  const { state } = useSession();
  const principalId = state.status === "signed-in" ? state.user.id : null;
  const authorization = useRef({ principalId, workspaces });
  authorization.current = { principalId, workspaces };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return useMemo(() => {
    const accessFor = (item: WorkspaceSummary) =>
      makeCaptureAccess(item, principalId, authorization, mounted);
    return {
      current: accessFor(workspace),
      all: Arr.flatMap(workspaces, (item) => Option.toArray(Option.fromNullOr(accessFor(item)))),
    };
  }, [principalId, workspace, workspaces]);
}

type CapturePrincipal = CaptureScope["principalId"];

function makeCaptureAccess(
  item: WorkspaceSummary,
  principalId: CapturePrincipal | null,
  authorization: RefObject<{
    principalId: CapturePrincipal | null;
    workspaces: readonly WorkspaceSummary[];
  }>,
  mounted: RefObject<boolean>,
): CaptureAccess | null {
  if (principalId === null || !mayCapture(principalId, item)) return null;
  return {
    scope: { principalId, workspaceId: item.id, workspaceSlug: item.slug },
    canWrite: () => canStillCapture(item.id, principalId, authorization.current, mounted.current),
  };
}

function canStillCapture(
  workspaceId: WorkspaceSummary["id"],
  principalId: CapturePrincipal,
  current: { principalId: CapturePrincipal | null; workspaces: readonly WorkspaceSummary[] },
  mounted: boolean,
) {
  const found = Option.getOrUndefined(
    Arr.findFirst(current.workspaces, ({ id }) => id === workspaceId),
  );
  return (
    mounted &&
    current.principalId === principalId &&
    found !== undefined &&
    mayCapture(current.principalId, found)
  );
}

const loadQueueSummary = Effect.fn("CaptureQueueSummary.load")(function* (
  queue: CaptureQueueInstance,
  principalId: CapturePrincipal,
  workspaces: readonly WorkspaceSummary[],
) {
  const entries = yield* Effect.forEach(
    workspaces,
    (item) =>
      fromMobilePromise(() =>
        queue.load({ principalId, workspaceId: item.id, workspaceSlug: item.slug }),
      ).pipe(Effect.map((jobs) => ({ jobs, canWrite: mayCapture(principalId, item) }))),
    { concurrency: "unbounded" },
  );
  return summarizeCaptureJobs(entries);
});

export function useCaptureQueueSummary(): CaptureQueueSummary {
  const queue = useCaptureQueue();
  const { workspaces } = useWorkspace();
  const { state } = useSession();
  const principalId = state.status === "signed-in" ? state.user.id : null;
  const [summary, setSummary] = useState<CaptureQueueSummary>(EMPTY_SUMMARY);

  useEffect(() => {
    if (principalId === null || workspaces.length === 0) {
      setSummary(EMPTY_SUMMARY);
      return;
    }
    return watchCaptureQueue(
      queue,
      (scope) => scope.principalId === principalId,
      loadQueueSummary(queue, principalId, workspaces),
      setSummary,
    );
  }, [queue, principalId, workspaces]);

  return summary;
}

export function useRejectedReceipts(expenseId: ExpenseId | null) {
  const queue = useCaptureQueue();
  const { workspace } = useWorkspace();
  const { state } = useSession();
  const principalId = state.status === "signed-in" ? state.user.id : null;
  const { current } = useCaptureAccess();
  const [rejected, setRejected] = useState<readonly RejectedReceipt[]>([]);

  useEffect(() => {
    if (principalId === null || expenseId === null) {
      setRejected([]);
      return;
    }
    const scope = { principalId, workspaceId: workspace.id, workspaceSlug: workspace.slug };
    return watchCaptureQueue(
      queue,
      (changed) => changed.principalId === principalId && changed.workspaceId === workspace.id,
      fromMobilePromise(() => queue.loadRejected(scope, expenseId)),
      setRejected,
    );
  }, [queue, expenseId, principalId, workspace.id, workspace.slug]);

  return { rejected, ...rejectedReceiptActions(queue, current, expenseId) };
}

function rejectedReceiptActions(
  queue: CaptureQueueInstance,
  current: CaptureAccess | null,
  expenseId: ExpenseId | null,
) {
  if (current === null || expenseId === null) {
    const noop = () => runFeatureEffect(Effect.void);
    return { dismiss: noop, clearAll: noop };
  }
  return {
    dismiss: (fileKey: string) => queue.dismissRejected(current, expenseId, fileKey),
    clearAll: () => queue.clearRejected(current, expenseId),
  };
}

function watchCaptureQueue<A, E>(
  queue: CaptureQueueInstance,
  matches: (scope: CaptureScope) => boolean,
  load: Effect.Effect<A, E>,
  publish: (value: A) => void,
) {
  let active = true;
  let generation = 0;
  const refresh = Effect.fn("CaptureQueue.refresh")(
    function* () {
      const currentGeneration = ++generation;
      const value = yield* load;
      if (active && currentGeneration === generation) publish(value);
    },
    Effect.ignore,
    runFeatureEffect,
  );
  const unsubscribe = queue.subscribe((scope) => {
    if (matches(scope)) refresh();
  });
  refresh();
  return () => {
    active = false;
    unsubscribe();
  };
}

export function useCaptureNetwork(): CaptureNetwork {
  const api = useApi();
  const transfer = useTransfer();
  return useMemo(
    () => ({
      isOnline: Effect.fn("CaptureNetwork.isOnline")(
        function* () {
          const { getNetworkStateAsync } = yield* fromMobilePromise(() => import("expo-network"));
          const state = yield* fromMobilePromise(getNetworkStateAsync);
          return state.isConnected !== false && state.isInternetReachable !== false;
        },
        Effect.orElseSucceed(() => true),
        runFeatureEffect,
      ),
      record: (scope, key, payload) =>
        runFeatureEffect(
          fromMobilePromise(() =>
            api.store((store) =>
              store.recordForCapture({
                params: { workspaceId: scope.workspaceId },
                headers: idempotencyHeaders(key),
                payload,
              }),
            ),
          ).pipe(
            Effect.map((response) => {
              if (response._tag === "Err") return response;
              const expense = decodeExpenseDetail(response.value);
              return expense === null
                ? ({ _tag: "Err", error: UiError.unexpected(200) } as const)
                : ({ _tag: "Ok", value: expense.id } as const);
            }),
          ),
        ),
      upload: transfer.upload,
    }),
    [api, transfer],
  );
}

export function useWorkspaceCaptureJobs() {
  const queue = useCaptureQueue();
  const { current } = useCaptureAccess();
  const [snapshot, setSnapshot] = useState<{
    readonly scope: CaptureScope;
    readonly jobs: readonly import("./capture-queue").CaptureJob[];
  } | null>(null);
  useEffect(() => {
    if (current === null) return;
    const { scope } = current;
    return watchCaptureQueue(
      queue,
      (changed) =>
        changed.principalId === scope.principalId && changed.workspaceId === scope.workspaceId,
      fromMobilePromise(() => queue.load(scope)),
      (jobs) => setSnapshot({ scope, jobs }),
    );
  }, [queue, current]);
  return snapshot?.scope === current?.scope ? (snapshot?.jobs ?? []) : [];
}
