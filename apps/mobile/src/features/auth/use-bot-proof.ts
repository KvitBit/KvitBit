/**
 * Thin React hook over `makeBotProof` and the frozen `fetchChallenge`/`solveChallenge` seam
 * (agreement #922/#925).
 */
import type { BotScope } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type BotProofState,
  fetchChallenge,
  solveChallenge,
} from "../../platform/altcha/bot-proof";
import { useSession } from "../../session/session-provider";
import { forkFeatureEffect, runFeatureEffect } from "../shared/ui-effect";
import { type BotProofController, makeBotProof } from "./bot-proof-model";

const BOT_PROOF_REVEAL_DELAY_MS = 2_000;

const useDelayedReveal = (busy: boolean, revealed: boolean, onReveal: () => void) => {
  useEffect(() => {
    if (!busy || revealed === true) return;
    let active = true;
    forkFeatureEffect(
      Effect.sleep(BOT_PROOF_REVEAL_DELAY_MS).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (active) onReveal();
          }),
        ),
      ),
    );
    return () => {
      active = false;
    };
  }, [busy, revealed, onReveal]);
};

export interface UseBotProofOptions {
  /** `"auto"` starts solving immediately on mount; `"idle"` stays `NotRequired` until triggered. */
  readonly initial?: "auto" | "idle";
}

export interface BotProofHandle {
  readonly state: BotProofState;
  readonly start: () => Promise<BotProofState>;
  readonly restart: () => Promise<BotProofState>;
  readonly cancel: () => void;
  readonly ensureFresh: () => Promise<BotProofState>;
  readonly reveal: () => void;
  readonly payload: string | null;
  readonly busy: boolean;
  readonly visible: boolean;
}

export const useBotProof = (
  options: UseBotProofOptions & { readonly scope: BotScope },
): BotProofHandle => {
  const { scope } = options;
  const { origin } = useSession();
  const initial = options.initial ?? "auto";
  const [state, setState] = useState<BotProofState>({ _tag: "NotRequired" });
  const [revealed, setRevealed] = useState(false);
  const stateRef = useRef<BotProofState>(state);
  const controllerRef = useRef<BotProofController | null>(null);

  const updateState = useCallback((next: BotProofState) => {
    stateRef.current = next;
    setState(next);
    if (next._tag === "NotRequired") setRevealed(false);
  }, []);

  useEffect(() => {
    const controller = makeBotProof({
      fetchChallenge,
      solveChallenge,
      origin,
      scope,
      onState: updateState,
    });
    controllerRef.current = controller;
    if (initial === "auto") {
      forkFeatureEffect(Effect.promise(controller.start));
    } else {
      updateState({ _tag: "NotRequired" });
    }
    return () => {
      controller.cancel();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [origin, scope, initial, updateState]);

  const busy = state._tag === "Fetching" || state._tag === "Solving";
  const reveal = useCallback(() => {
    setRevealed(true);
  }, []);
  useDelayedReveal(busy, revealed, reveal);

  const idle = useCallback(
    () => runFeatureEffect(Effect.succeed<BotProofState>({ _tag: "NotRequired" })),
    [],
  );
  const start = useCallback(() => controllerRef.current?.start() ?? idle(), [idle]);
  const restart = useCallback(() => controllerRef.current?.restart() ?? idle(), [idle]);
  const cancel = useCallback(() => {
    controllerRef.current?.cancel();
  }, []);
  const ensureFresh = useCallback(() => {
    const current = stateRef.current._tag;
    if (current === "Fetching" || current === "Solving") setRevealed(true);
    return controllerRef.current?.ensureFresh() ?? idle();
  }, [idle]);

  return {
    state,
    start,
    restart,
    cancel,
    ensureFresh,
    reveal,
    payload: state._tag === "Solved" ? state.payload : null,
    busy,
    visible: state._tag === "Failed" || (state._tag !== "NotRequired" && revealed),
  };
};
