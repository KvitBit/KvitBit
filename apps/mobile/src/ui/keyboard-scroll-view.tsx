import * as Predicate from "effect/Predicate";
import { type ComponentRef, useCallback, useEffect, useMemo, useRef } from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  ScrollView,
  type ScrollViewProps,
} from "react-native";
import {
  KeyboardScrollContext,
  type KeyboardScrollController,
  type MeasurableView,
  scrollTargetForField,
  useKeyboardInset,
} from "./keyboard";

export interface KeyboardAwareScrollViewProps extends ScrollViewProps {
  readonly keyboardInset?: number;
}

/**
 * ScrollView that keeps the currently focused field scrolled above the software keyboard after
 * the viewport shrinks or focus moves to another input.
 */
export function KeyboardAwareScrollView({
  keyboardInset: explicitInset,
  onLayout,
  onScroll,
  scrollEventThrottle,
  children,
  ...rest
}: KeyboardAwareScrollViewProps) {
  const measuredInset = useKeyboardInset(explicitInset === undefined);
  const keyboardInset = explicitInset ?? measuredInset;
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollYRef = useRef(0);
  const focusedFieldRef = useRef<MeasurableView | null>(null);
  const keyboardInsetRef = useRef(keyboardInset);
  const prevHeightRef = useRef<number | null>(null);
  keyboardInsetRef.current = keyboardInset;

  const revealFocused = useCallback(() => {
    if (Platform.OS === "web") return;
    const scrollView = scrollRef.current;
    const field = focusedFieldRef.current;
    if (
      scrollView === null ||
      field === null ||
      !Predicate.isFunction(scrollView.measureInWindow) ||
      !Predicate.isFunction(field.measureInWindow)
    ) {
      return;
    }
    scrollView.measureInWindow((_sx, viewportTop, _sw, viewportHeight) => {
      field.measureInWindow?.((_fx, fieldTop, _fw, fieldHeight) => {
        const target = scrollTargetForField({
          scrollY: scrollYRef.current,
          viewportTop,
          viewportHeight,
          fieldTop,
          fieldHeight,
        });
        if (target !== null) {
          scrollView.scrollTo({ y: target, animated: true });
        }
      });
    });
  }, []);

  useEffect(() => {
    if (keyboardInset <= 0 || focusedFieldRef.current === null) return;
    const frame = requestAnimationFrame(revealFocused);
    return () => cancelAnimationFrame(frame);
  }, [keyboardInset, revealFocused]);

  const controller = useMemo<KeyboardScrollController>(
    () => ({
      reveal: (node) => revealGroup(scrollRef.current, scrollYRef.current, node),
      focusField: (node) => {
        focusedFieldRef.current = node;
        if (keyboardInsetRef.current > 0) revealFocused();
      },
      blurField: (node) => {
        if (focusedFieldRef.current === node) focusedFieldRef.current = null;
      },
    }),
    [revealFocused],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const height = event.nativeEvent.layout.height;
      const shrank = prevHeightRef.current !== null && height < prevHeightRef.current;
      prevHeightRef.current = height;
      onLayout?.(event);
      if (shrank && keyboardInsetRef.current > 0) revealFocused();
    },
    [onLayout, revealFocused],
  );

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollYRef.current = event.nativeEvent.contentOffset.y;
      onScroll?.(event);
    },
    [onScroll],
  );

  return (
    <KeyboardScrollContext.Provider value={controller}>
      <ScrollView
        ref={scrollRef}
        scrollEventThrottle={scrollEventThrottle ?? 16}
        onLayout={handleLayout}
        onScroll={handleScroll}
        {...rest}
      >
        {children}
      </ScrollView>
    </KeyboardScrollContext.Provider>
  );
}

function revealGroup(
  scroll: ComponentRef<typeof ScrollView> | null,
  scrollY: number,
  node: MeasurableView,
) {
  if (scroll === null) return;
  scroll.measureInWindow((_x, top) =>
    node.measureInWindow?.((_fx, y) =>
      scroll.scrollTo({ y: Math.max(0, scrollY + y - top - 16), animated: true }),
    ),
  );
}
