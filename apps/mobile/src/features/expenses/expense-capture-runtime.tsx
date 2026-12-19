import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import { addNetworkStateListener } from "expo-network";
import { router, useGlobalSearchParams, usePathname } from "expo-router";
import { type RefObject, useEffect, useRef } from "react";
import { AppState } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf, navigate } from "../../navigation/routes";
import {
  acknowledgeSharedFiles,
  listPendingSharedFiles,
  subscribeSharedFiles,
} from "../../platform/capture/share-intent";
import { fromMobilePromise } from "../../runtime/request-intent";
import { useOverlay } from "../../ui";
import { runFeatureCallback, runFeatureEffect } from "../ui-effect";
import { captureIssueText } from "./capture-feedback";
import type { CaptureAccess, CaptureJob, CaptureNetwork } from "./capture-queue";
import { type CaptureQueueInstance, useCaptureQueue } from "./capture-queue-instance";
import { importSharedReceipts } from "./capture-share";
import { useCaptureAccess, useCaptureNetwork } from "./use-expense-capture";

export function ExpenseCaptureRuntime() {
  const queue = useCaptureQueue();
  const { current: access, all } = useCaptureAccess();
  const network = useCaptureNetwork();
  const i18n = useI18n();
  const overlay = useOverlay();
  const route = useGlobalSearchParams<{ captureId?: string }>();
  const latest = {
    pathname: usePathname(),
    captureId: route.captureId,
    t: i18n.t,
    local: i18n.local,
    toast: overlay.toast,
  };
  const active = useRef(latest);
  active.current = latest;

  useEffect(() => subscribeQueueDrains(queue, all, network, active), [queue, all, network]);
  useEffect(() => subscribeSharedReceiptImports(queue, access, active), [queue, access]);

  return null;
}

interface CaptureRuntimeView {
  readonly pathname: string;
  readonly captureId: string | undefined;
  readonly t: I18n["t"];
  readonly local: I18n["local"];
  readonly toast: ReturnType<typeof useOverlay>["toast"];
}

function subscribeQueueDrains(
  queue: CaptureQueueInstance,
  accesses: readonly CaptureAccess[],
  network: CaptureNetwork,
  active: RefObject<CaptureRuntimeView>,
) {
  if (accesses.length === 0) return;
  let disposed = false;
  let running = false;
  let requested = false;
  let reconnect = false;
  let signedIn = true;
  let cancelRetry: (() => void) | undefined;

  function drain(online = false) {
    if (disposed) return;
    reconnect ||= online;
    if (running) {
      requested = true;
      return;
    }
    cancelRetry?.();
    running = true;
    const options = { reconnect, signedIn };
    reconnect = false;
    signedIn = false;
    runFeatureEffect(
      Effect.forEach(
        accesses,
        (candidate) =>
          fromMobilePromise(() => queue.drain(candidate, network, options)).pipe(Effect.result),
        {
          concurrency: "unbounded",
        },
      ),
    )
      .then((results) => {
        if (disposed) return;
        const nextAt = notifyCompletedCaptures(results, active);
        if (nextAt !== Number.POSITIVE_INFINITY) {
          cancelRetry = scheduleCaptureRetry(nextAt, () => {
            cancelRetry = undefined;
            drain();
          });
        }
      })
      .finally(() => {
        running = false;
        if (requested) {
          requested = false;
          drain();
        }
      });
  }

  const unsubscribe = queue.subscribe(() => drain());
  const app = AppState.addEventListener("change", (state) => {
    if (state === "active") drain();
  });
  const connection = addNetworkStateListener((state) => {
    if (state.isConnected === true && state.isInternetReachable !== false) drain(true);
  });
  drain();

  return () => {
    disposed = true;
    cancelRetry?.();
    unsubscribe();
    app.remove();
    connection.remove();
  };
}

function scheduleCaptureRetry(nextAt: number, onRetry: () => void) {
  return runFeatureCallback({
    effect: Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => Effect.sleep(Math.max(0, nextAt - now))),
    ),
    onExit: (exit) => {
      if (Exit.isSuccess(exit)) onRetry();
    },
  });
}

function subscribeSharedReceiptImports(
  queue: CaptureQueueInstance,
  access: CaptureAccess | null,
  active: RefObject<CaptureRuntimeView>,
) {
  if (access === null) return;
  let disposed = false;
  let running = false;
  let requested = false;
  const receive = () => {
    if (disposed) return;
    if (running) {
      requested = true;
      return;
    }
    running = true;
    importSharedReceipts(access, queue, {
      list: listPendingSharedFiles,
      acknowledge: acknowledgeSharedFiles,
    })
      .then((staged) => {
        if (disposed || staged === null || !access.canWrite()) return;
        showSharedReceiptImport(access, staged, active.current);
      })
      .catch(() => {
        if (!disposed && access.canWrite()) active.current.toast(active.current.t("error.unknown"));
      })
      .finally(() => {
        running = false;
        if (requested) {
          requested = false;
          receive();
        }
      });
  };
  const unsubscribe = subscribeSharedFiles(receive);
  const app = AppState.addEventListener("change", (state) => {
    if (state === "active") receive();
  });
  receive();
  return () => {
    disposed = true;
    unsubscribe();
    app.remove();
  };
}

type DrainResult = Awaited<ReturnType<CaptureQueueInstance["drain"]>>;

function notifyCompletedCaptures(
  results: readonly Result.Result<DrainResult, unknown>[],
  active: RefObject<CaptureRuntimeView>,
) {
  let nextAt = Number.POSITIVE_INFINITY;
  for (const result of results) {
    if (Result.isFailure(result)) continue;
    nextAt = Math.min(nextAt, result.success.nextAt ?? Number.POSITIVE_INFINITY);
    for (const job of result.success.completed) showCompletedReceipt(job, active.current);
  }
  return nextAt;
}

function showCompletedReceipt(job: CaptureJob, { t, toast }: CaptureRuntimeView) {
  const id = job.expenseId;
  if (id === null) return;
  const rejected = Arr.some(job.files, ({ result }) => result?.kind === "rejected");
  toast(t(rejected ? "error.invalid" : "common.toast.saved"), {
    label: t("common.action.open"),
    onPress: () => navigate({ _tag: "Expense", ws: job.scope.workspaceSlug, id, mode: "edit" }),
  });
}

type StagedShare = NonNullable<Awaited<ReturnType<typeof importSharedReceipts>>>;

function showSharedReceiptImport(
  access: CaptureAccess,
  staged: StagedShare,
  view: CaptureRuntimeView,
) {
  for (const issue of staged.issues) view.toast(captureIssueText(view)(issue));
  if (staged.job === undefined) return;
  const href = hrefOf({ _tag: "ExpenseCapture", ws: access.scope.workspaceSlug });
  if (view.pathname === href && view.captureId === staged.job.key) return;
  router.push(`${href}?captureId=${encodeURIComponent(staged.job.key)}`);
}
