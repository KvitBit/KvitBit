import type { ImportSessionView } from "@kvitbit/api-contract";
import { importSessionPollPolicy } from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Network from "expo-network";
import { useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { runFeatureCallback } from "../shared/ui-effect";

type CheckingItem = NonNullable<ImportSessionView["checking"]>["item"];

const isReachable = (state: Network.NetworkState): boolean =>
  state.isConnected !== false && state.isInternetReachable !== false;

const probeOnline = () =>
  Effect.tryPromise({
    try: () => Network.getNetworkStateAsync(),
    catch: () => "unavailable",
  }).pipe(
    Effect.map(isReachable),
    Effect.orElseSucceed(() => true),
  );

/** Tracks AppState foreground/background and fires `onForeground` on return to active. */
function useAppForeground(onForeground: () => void): boolean {
  const [active, setActive] = useState<boolean>(() => AppState.currentState === "active");
  const prevActive = useRef(active);
  const callbackRef = useRef(onForeground);
  callbackRef.current = onForeground;

  useEffect(() => {
    const onChange = (nextStatus: AppStateStatus) => {
      const nextActive = nextStatus === "active";
      const returning = !prevActive.current && nextActive;
      prevActive.current = nextActive;
      setActive(nextActive);
      if (returning) callbackRef.current();
    };
    const subscription = AppState.addEventListener("change", onChange);
    return () => subscription.remove();
  }, []);

  return active;
}

/** Tracks network reachability and fires `onReconnect` when transitioning offline -> online. */
function useNetworkOnline(onReconnect: () => void): boolean {
  const [online, setOnline] = useState<boolean>(true);
  const prevOnline = useRef<boolean | null>(null);
  const callbackRef = useRef(onReconnect);
  callbackRef.current = onReconnect;

  useEffect(() => {
    const handle = (next: boolean) => {
      const reconnected = prevOnline.current === false && next;
      prevOnline.current = next;
      setOnline(next);
      if (reconnected) callbackRef.current();
    };
    const sub = Network.addNetworkStateListener((state) => {
      if (state.isConnected === undefined && state.isInternetReachable === undefined) return;
      handle(isReachable(state));
    });
    const cancelProbe = runFeatureCallback({
      effect: probeOnline(),
      onExit: (exit) => {
        if (Exit.isSuccess(exit) && prevOnline.current === null) handle(exit.value);
      },
    });
    return () => {
      cancelProbe();
      sub.remove();
    };
  }, []);

  return online;
}

export interface SessionTransitionHints {
  readonly resumedItem: CheckingItem | null;
  readonly cameFromChecking: boolean;
}

/** Tracks checking -> running (`resumedItem`) and checking -> review (`cameFromChecking`) transitions. */
export function useSessionTransitionHints(
  session: ImportSessionView | null,
): SessionTransitionHints {
  const prevRef = useRef<ImportSessionView | null>(null);
  const [hints, setHints] = useState<SessionTransitionHints>({
    resumedItem: null,
    cameFromChecking: false,
  });

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = session;
    if (session === null) {
      setHints({ resumedItem: null, cameFromChecking: false });
      return;
    }
    if (prev !== null && prev.id !== session.id) {
      setHints({ resumedItem: null, cameFromChecking: false });
      return;
    }
    if (prev?.state === "checking" && session.state === "running" && prev.checking !== null) {
      setHints({ resumedItem: prev.checking.item, cameFromChecking: false });
      return;
    }
    if (prev?.state === "checking" && session.state === "review") {
      setHints({ resumedItem: null, cameFromChecking: true });
      return;
    }
    if (session.state !== "running" && session.state !== "review") {
      setHints({ resumedItem: null, cameFromChecking: false });
    } else if (session.state === "review" && prev?.state !== "review") {
      setHints((current) => ({ ...current, resumedItem: null }));
    }
  }, [session]);

  return hints;
}

/**
 * Polls an open import session according to `importSessionPollPolicy`,
 * pausing in the background and refetching immediately on foreground or reconnect.
 */
export function useImportSessionPolling(params: {
  readonly session: ImportSessionView | null;
  readonly pauseIdle: boolean;
  readonly onPoll: () => void;
}): { readonly online: boolean } {
  const { session, pauseIdle, onPoll } = params;
  const pollRef = useRef(onPoll);
  pollRef.current = onPoll;
  const sessionId = session?.id ?? null;
  const sessionRevision = session?.revision ?? null;
  const sessionState = session?.state ?? null;

  const triggerNow = () => {
    if (sessionId !== null) pollRef.current();
  };

  const appActive = useAppForeground(triggerNow);
  const online = useNetworkOnline(triggerNow);

  useEffect(() => {
    if (sessionId === null || sessionRevision === null || sessionState === null || !appActive) {
      return;
    }
    const loop = Effect.gen(function* () {
      let idlePolls = 0;
      while (true) {
        const policy = importSessionPollPolicy({ state: sessionState, idlePolls, online });
        if (!policy.shouldPoll || policy.intervalMs === null) return;
        if (pauseIdle && policy.mode === "idle") return;
        yield* Effect.sleep(policy.intervalMs);
        if (policy.mode === "idle") idlePolls += 1;
        pollRef.current();
      }
    });
    return runFeatureCallback({ effect: loop, onExit: () => undefined });
  }, [sessionId, sessionRevision, sessionState, appActive, online, pauseIdle]);

  return { online };
}
