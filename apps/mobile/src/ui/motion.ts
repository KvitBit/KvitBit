import {
  type CubicBezierTuple,
  MOTION_EASING,
  type MotionEasingName,
} from "@kvitbit/ui-port/theme";
import * as Effect from "effect/Effect";
import { createContext, useContext, useSyncExternalStore } from "react";
import {
  AccessibilityInfo,
  Easing,
  type EasingFunction,
  type LayoutChangeEvent,
  Platform,
} from "react-native";
import { forkMobileEffect, fromMobilePromise } from "../runtime/request-intent";

export {
  MOTION_DURATION_MS,
  MOTION_EASING,
  MOTION_SPEC,
  type MotionEasingName,
  type MotionPhase,
} from "@kvitbit/ui-port/theme";

const bezier = ([x1, y1, x2, y2]: CubicBezierTuple): EasingFunction =>
  Easing.bezier(x1, y1, x2, y2);

/** Material Design 3 easing functions for React Native `Animated`. */
export const motionEasing: Readonly<Record<MotionEasingName, EasingFunction>> = {
  standard: bezier(MOTION_EASING.standard),
  standardDecelerate: bezier(MOTION_EASING.standardDecelerate),
  standardAccelerate: bezier(MOTION_EASING.standardAccelerate),
  emphasizedDecelerate: bezier(MOTION_EASING.emphasizedDecelerate),
  emphasizedAccelerate: bezier(MOTION_EASING.emphasizedAccelerate),
};

export const nativeMotionDriver = (): boolean => Platform.OS !== "web";

export type SheetMeasureHandler = (event: LayoutChangeEvent) => void;

export const SheetMeasureContext = createContext<SheetMeasureHandler | undefined>(undefined);

/** Reports a bottom sheet panel's laid-out height to its enclosing `BackdropModal`. */
export const useMeasureSheet = (): SheetMeasureHandler | undefined =>
  useContext(SheetMeasureContext);

const readWebReducedMotion = (): boolean =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

const reducedMotionListeners = new Set<() => void>();
let reducedMotionValue = false;
let stopReducedMotionSubscription: (() => void) | undefined;

const notifyReducedMotion = (next: boolean) => {
  if (reducedMotionValue === next) return;
  reducedMotionValue = next;
  for (const listener of reducedMotionListeners) listener();
};

const startReducedMotionSubscription = (): (() => void) => {
  let active = true;
  let changedByEvent = false;
  reducedMotionValue = readWebReducedMotion();

  fromMobilePromise(() => AccessibilityInfo.isReduceMotionEnabled()).pipe(
    Effect.tap((enabled) =>
      Effect.sync(() => {
        if (active && !changedByEvent) notifyReducedMotion(enabled || readWebReducedMotion());
      }),
    ),
    Effect.ignore,
    forkMobileEffect,
  );

  const nativeSub = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
    changedByEvent = true;
    if (active) notifyReducedMotion(enabled);
  });

  const media = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
  const onMediaChange = (event: MediaQueryListEvent) => {
    changedByEvent = true;
    if (active) notifyReducedMotion(event.matches);
  };
  media?.addEventListener?.("change", onMediaChange);

  return () => {
    active = false;
    nativeSub.remove();
    media?.removeEventListener?.("change", onMediaChange);
  };
};

const subscribeReducedMotion = (listener: () => void): (() => void) => {
  if (reducedMotionListeners.size === 0) {
    stopReducedMotionSubscription = startReducedMotionSubscription();
  }
  reducedMotionListeners.add(listener);
  return () => {
    reducedMotionListeners.delete(listener);
    if (reducedMotionListeners.size === 0) {
      stopReducedMotionSubscription?.();
      stopReducedMotionSubscription = undefined;
      reducedMotionValue = readWebReducedMotion();
    }
  };
};

const getReducedMotionSnapshot = (): boolean =>
  reducedMotionListeners.size > 0 ? reducedMotionValue : readWebReducedMotion();

/** Subscribes to native and web reduced-motion preferences via a shared listener. */
export const useReducedMotion = (): boolean =>
  useSyncExternalStore(subscribeReducedMotion, getReducedMotionSnapshot, () => false);
