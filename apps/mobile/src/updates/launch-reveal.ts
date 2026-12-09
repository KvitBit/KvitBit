import type { LaunchGate } from "./launch-update";

/** Which launch surface handed off to the app: the native splash or the "Updating…" loader. */
export type RevealEntry = "splash" | "updating";

/**
 * Hand-off from the launch surfaces to the app:
 * - `pending`: the native splash is still up (manifest check or session restore).
 * - `updating`: `LaunchUpdateScreen` loops its loader.
 * - `settling`: the app is ready; the loader finishes its last punch on top of it.
 * - `revealing`: `SplashRevealOverlay` plays over the app.
 * - `done`: no overlay.
 */
export type LaunchReveal =
  | { readonly kind: "pending" }
  | { readonly kind: "updating" }
  | { readonly kind: "settling" }
  | { readonly kind: "revealing"; readonly entry: RevealEntry }
  | { readonly kind: "done" };

export type LaunchRevealEvent =
  | {
      readonly kind: "gate";
      readonly gate: LaunchGate;
      readonly platform: string;
      readonly restarted?: boolean;
    }
  | { readonly kind: "settled" }
  | { readonly kind: "revealed" };

export const initialLaunchReveal: LaunchReveal = { kind: "pending" };

const onReady = (state: LaunchReveal, platform: string, restarted: boolean): LaunchReveal => {
  if (state.kind === "updating") return { kind: "settling" };
  // Web and OTA-reloaded launches have no native splash screen to reveal from.
  if (state.kind === "pending") {
    return platform === "web" || restarted
      ? { kind: "done" }
      : { kind: "revealing", entry: "splash" };
  }
  return state;
};

/** Applying the same gate twice is a no-op, so the navigator can apply it during render. */
const onGate = (
  state: LaunchReveal,
  gate: LaunchGate,
  platform: string,
  restarted: boolean,
): LaunchReveal => {
  if (gate === "required") return state.kind === "done" ? state : { kind: "done" };
  if (gate === "updating") return state.kind === "updating" ? state : { kind: "updating" };
  if (gate === "ready") return onReady(state, platform, restarted);
  return state;
};

export const nextLaunchReveal = ({
  state,
  event,
}: {
  readonly state: LaunchReveal;
  readonly event: LaunchRevealEvent;
}): LaunchReveal => {
  if (event.kind === "gate") {
    return onGate(state, event.gate, event.platform, event.restarted ?? false);
  }
  if (event.kind === "settled") {
    return state.kind === "settling" ? { kind: "revealing", entry: "updating" } : state;
  }
  return state.kind === "revealing" ? { kind: "done" } : state;
};

export type LaunchBase = "required" | "routes" | "skeleton" | "none";
export type LaunchOverlay = "none" | "loader" | "settling" | "reveal-splash" | "reveal-updating";

export interface LaunchLayers {
  readonly base: LaunchBase;
  readonly overlay: LaunchOverlay;
}

const overlayFor = (reveal: LaunchReveal): LaunchOverlay => {
  if (reveal.kind === "settling") return "settling";
  if (reveal.kind === "revealing")
    return reveal.entry === "splash" ? "reveal-splash" : "reveal-updating";
  return reveal.kind === "updating" ? "loader" : "none";
};

const BASE_BY_GATE: Readonly<Record<LaunchGate, LaunchBase>> = {
  required: "required",
  checking: "none",
  updating: "none",
  restoring: "skeleton",
  ready: "routes",
};

/**
 * What the root navigator renders under and over the app. The loader keeps one overlay slot from
 * `updating` through `settling`, so it never remounts mid-punch. After an update the loader also
 * covers session restore instead of flashing the skeleton.
 */
export const launchLayers = ({
  gate,
  reveal,
}: {
  readonly gate: LaunchGate;
  readonly reveal: LaunchReveal;
}): LaunchLayers => {
  const overlay = overlayFor(reveal);
  if (gate === "required") return { base: "required", overlay: "none" };
  if (gate === "restoring" && overlay === "loader") return { base: "none", overlay };
  return { base: BASE_BY_GATE[gate], overlay };
};

/** The native splash hides once a surface that matches it is on screen. */
export const hidesNativeSplash = (layers: LaunchLayers): boolean =>
  layers.base === "required" ||
  layers.overlay === "loader" ||
  (layers.base === "routes" && layers.overlay !== "reveal-splash");
