import type { LaunchGate } from "./launch-update";

/** Which launch surface handed off to the app: the native splash or the "Updating…" loader. */
export type RevealEntry = "splash" | "updating";

/**
 * Hand-off from the launch surfaces to the app:
 * - `pending`: the native splash is still up (manifest check or session restore).
 * - `holding`: an OTA-reloaded native launch holds the static splash mark while session restores.
 * - `updating`: `LaunchSplashSurface` loops its loader.
 * - `settling`: the app is ready; the loader finishes its last punch on top of it.
 * - `revealing`: `SplashRevealOverlay` plays over the app.
 * - `done`: no overlay.
 */
export type LaunchReveal =
  | { readonly kind: "pending" }
  | { readonly kind: "holding" }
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

const onReady = (state: LaunchReveal, platform: string): LaunchReveal => {
  if (state.kind === "updating") return { kind: "settling" };
  // Web has no native splash screen to reveal from.
  if (state.kind === "pending" || state.kind === "holding") {
    return platform === "web" ? { kind: "done" } : { kind: "revealing", entry: "splash" };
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
  if (gate === "restoring" && restarted && platform !== "web" && state.kind === "pending") {
    return { kind: "holding" };
  }
  if (gate === "ready") return onReady(state, platform);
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

export type LaunchBase = "routes" | "skeleton" | "none";
export type LaunchOverlay =
  | "none"
  | "splash"
  | "loader"
  | "settling"
  | "required"
  | "reveal-splash"
  | "reveal-updating";

export interface LaunchLayers {
  readonly base: LaunchBase;
  readonly overlay: LaunchOverlay;
}

const overlayFor = (reveal: LaunchReveal): LaunchOverlay => {
  if (reveal.kind === "holding") return "splash";
  if (reveal.kind === "settling") return "settling";
  if (reveal.kind === "revealing")
    return reveal.entry === "splash" ? "reveal-splash" : "reveal-updating";
  return reveal.kind === "updating" ? "loader" : "none";
};

const BASE_BY_GATE: Readonly<Record<LaunchGate, LaunchBase>> = {
  required: "none",
  checking: "none",
  updating: "none",
  restoring: "skeleton",
  ready: "routes",
};

/**
 * What the root navigator renders under and over the app. The launch surface keeps one overlay slot
 * across `splash`, `loader`, `settling`, and `required`, so `MarkLoader` never remounts mid-punch
 * when transitioning between loading, error, and settling. After an update or OTA reload the
 * overlay also covers session restore instead of flashing the skeleton.
 */
export const launchLayers = ({
  gate,
  reveal,
}: {
  readonly gate: LaunchGate;
  readonly reveal: LaunchReveal;
}): LaunchLayers => {
  if (gate === "required") return { base: "none", overlay: "required" };
  const overlay = overlayFor(reveal);
  if (gate === "restoring" && (overlay === "loader" || overlay === "splash")) {
    return { base: "none", overlay };
  }
  return { base: BASE_BY_GATE[gate], overlay };
};

/** The native splash hides once a surface that matches it is on screen. */
export const hidesNativeSplash = (layers: LaunchLayers): boolean =>
  layers.overlay === "required" ||
  layers.overlay === "loader" ||
  layers.overlay === "splash" ||
  (layers.base === "routes" && layers.overlay !== "reveal-splash");
