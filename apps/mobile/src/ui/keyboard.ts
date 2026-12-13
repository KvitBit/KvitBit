import { createContext, type RefObject, useContext, useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";
import { type InsetPadding, useWindowInsets } from "./safe-area";

export const FIELD_KEYBOARD_GAP = 24;

export interface MeasurableView {
  readonly measureInWindow?: (
    callback: (x: number, y: number, width: number, height: number) => void,
  ) => void;
}

export interface KeyboardScrollController {
  readonly reveal?: (node: MeasurableView) => void;
  readonly focusField: (node: MeasurableView | null) => void;
  readonly blurField: (node: MeasurableView | null) => void;
}

export const KeyboardScrollContext = createContext<KeyboardScrollController | null>(null);

/**
 * Converts React Native's reported keyboard height into the bottom inset from the window edge.
 * Android (RN 0.88) reports `imeInsets.bottom - systemBars.bottom`, so edge-to-edge windows add
 * `bottomInset` back; iOS already includes the home indicator.
 */
export const keyboardInsetFromMetrics = ({
  platform,
  keyboardHeight,
  bottomInset,
}: {
  readonly platform: string;
  readonly keyboardHeight: number;
  readonly bottomInset: number;
}): number => {
  if (platform === "web" || keyboardHeight <= 0) return 0;
  return platform === "android" ? keyboardHeight + bottomInset : keyboardHeight;
};

/** Applies keyboard clearance to a modal's backdrop padding while keeping its base margin. */
export const withKeyboardBottomPadding = ({
  padding,
  keyboardInset,
  base,
}: {
  readonly padding: InsetPadding;
  readonly keyboardInset: number;
  readonly base: number;
}): InsetPadding =>
  keyboardInset > 0
    ? { ...padding, paddingBottom: Math.max(padding.paddingBottom, keyboardInset + base) }
    : padding;

/**
 * Vertical scroll offset that brings a focused field into the visible ScrollView viewport, or
 * `null` when it already fits with `gap` dp of breathing room.
 */
export const scrollTargetForField = ({
  scrollY,
  viewportTop,
  viewportHeight,
  fieldTop,
  fieldHeight,
  gap = FIELD_KEYBOARD_GAP,
}: {
  readonly scrollY: number;
  readonly viewportTop: number;
  readonly viewportHeight: number;
  readonly fieldTop: number;
  readonly fieldHeight: number;
  readonly gap?: number;
}): number | null => {
  if (viewportHeight <= 0) return null;
  const viewportBottom = viewportTop + viewportHeight;
  const fieldBottom = fieldTop + fieldHeight;
  if (fieldBottom + gap > viewportBottom) {
    return Math.max(0, scrollY + (fieldBottom + gap - viewportBottom));
  }
  if (fieldTop < viewportTop + gap) {
    return Math.max(0, scrollY - (viewportTop + gap - fieldTop));
  }
  return null;
};

const initialKeyboardHeight = (): number => {
  if (Platform.OS === "web") return 0;
  return Keyboard.isVisible() ? (Keyboard.metrics()?.height ?? 0) : 0;
};

/** Bottom window inset occupied by the software keyboard (0 when hidden or on web). */
export function useKeyboardInset(enabled = true): number {
  const insets = useWindowInsets();
  const [keyboardHeight, setKeyboardHeight] = useState(() =>
    enabled ? initialKeyboardHeight() : 0,
  );

  useEffect(() => {
    if (!enabled || Platform.OS === "web") return;
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const show = Keyboard.addListener(showEvent, (event) => {
      setKeyboardHeight(event.endCoordinates.height);
    });
    const hide = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [enabled]);

  if (!enabled) return 0;
  return keyboardInsetFromMetrics({
    platform: Platform.OS,
    keyboardHeight,
    bottomInset: insets.bottom,
  });
}

/** Registers a field container with the enclosing `KeyboardAwareScrollView` on focus/blur. */
export function useKeyboardFocus(ref: RefObject<MeasurableView | null>) {
  const controller = useContext(KeyboardScrollContext);
  return {
    onFocus: () => controller?.focusField(ref.current),
    onBlur: () => controller?.blurField(ref.current),
  };
}
