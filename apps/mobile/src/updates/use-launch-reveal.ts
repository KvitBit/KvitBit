import * as Updates from "expo-updates";
import { useCallback, useReducer } from "react";
import { Platform } from "react-native";
import {
  initialLaunchReveal,
  type LaunchReveal,
  type LaunchRevealEvent,
  nextLaunchReveal,
} from "./launch-reveal";
import type { LaunchGate } from "./launch-update";

const reduce = (state: LaunchReveal, event: LaunchRevealEvent): LaunchReveal =>
  nextLaunchReveal({ state, event });

export interface LaunchRevealState {
  readonly reveal: LaunchReveal;
  readonly settled: () => void;
  readonly revealed: () => void;
}

/**
 * Tracks the hand-off from the native splash or the "Updating…" loader to the app. The gate is
 * applied during render (it is idempotent), so the frame the app becomes ready already shows the
 * settling loader or the reveal instead of one bare frame of the app.
 */
export function useLaunchReveal(gate: LaunchGate): LaunchRevealState {
  const [stored, dispatch] = useReducer(reduce, initialLaunchReveal);
  const { restartCount } = Updates.useUpdates();
  const event = {
    kind: "gate",
    gate,
    platform: Platform.OS,
    restarted: restartCount > 0,
  } as const;
  const reveal = nextLaunchReveal({ state: stored, event });
  if (reveal !== stored && reveal.kind !== stored.kind) dispatch(event);
  const settled = useCallback(() => dispatch({ kind: "settled" }), []);
  const revealed = useCallback(() => dispatch({ kind: "revealed" }), []);
  return { reveal, settled, revealed };
}
