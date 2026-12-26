import { describe, expect, mock, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { act, type ReactElement, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Pressable, View } from "react-native";
import { clientRoot } from "../testing/client-root";
import { find, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { BackdropModal } from "./backdrop-modal";
import { MOTION_SPEC, useMeasureSheet, useReducedMotion } from "./motion";
import { SearchableSelectView } from "./searchable-select";
import { Text } from "./text";

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

interface ModalProps {
  readonly visible?: boolean;
  readonly animationType?: string;
  readonly onRequestClose?: () => void;
  readonly statusBarTranslucent?: boolean;
  readonly navigationBarTranslucent?: boolean;
}

interface PressableProps {
  readonly testID?: string;
  readonly accessible?: boolean;
  readonly importantForAccessibility?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly children?: ReactNode;
}

interface TransformEntry {
  readonly translateY?: unknown;
  readonly scale?: unknown;
}

interface ViewProps {
  readonly testID?: string;
  readonly className?: string;
  readonly pointerEvents?: string;
  readonly style?: {
    readonly opacity?: unknown;
    readonly backgroundColor?: string;
    readonly paddingTop?: number;
    readonly transform?: ReadonlyArray<TransformEntry>;
  };
  readonly onAccessibilityEscape?: () => void;
}

const reactProp = (node: Element, name: string): unknown => {
  const keys = Arr.filter(Reflect.ownKeys(node), Predicate.isString);
  return Option.match(Arr.findFirst(keys, Str.startsWith("__reactProps")), {
    onNone: () => undefined,
    onSome: (key) => {
      const props: unknown = Reflect.get(node, key);
      return props instanceof Object ? Reflect.get(props, name) : undefined;
    },
  });
};

describe("BackdropModal", () => {
  test("closes when the backdrop is tapped and keeps content as a sibling above it", () => {
    const onClose = mock(() => undefined);
    const onContentPress = mock(() => undefined);
    const tree = hostTree(
      <BackdropModal visible onClose={onClose}>
        <View testID="modal-content">
          <Pressable testID="inner-action" onPress={onContentPress}>
            <Text>Inside</Text>
          </Pressable>
        </View>
      </BackdropModal>,
      within,
    );

    const modal = find<ModalProps>(tree, "Modal");
    expect(modal?.props.visible).toBe(true);
    // Native modal animation is always disabled so the backdrop fades independently and never slides.
    expect(modal?.props.animationType).toBe("none");
    expect(modal?.props.statusBarTranslucent).toBe(true);
    expect(modal?.props.navigationBarTranslucent).toBe(true);

    const pressables = findAll<PressableProps>(tree, "Pressable");
    const backdrop = Option.getOrUndefined(
      Arr.findFirst(pressables, (node) => node.props.testID === "modal-backdrop"),
    );
    expect(backdrop?.props.accessible).toBe(false);
    expect(backdrop?.props.importantForAccessibility).toBe("no");
    expect(backdrop?.props.className).toBe("absolute inset-0");
    expect(backdrop?.props.disabled).toBe(false);
    // Backdrop is a sibling behind the content, not a wrapper around it.
    expect(backdrop?.props.children).toBeUndefined();

    const inner = Option.getOrUndefined(
      Arr.findFirst(pressables, (node) => node.props.testID === "inner-action"),
    );
    inner?.props.onPress?.();
    expect(onContentPress).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(0);

    backdrop?.props.onPress?.();
    expect(onClose).toHaveBeenCalledTimes(1);

    modal?.props.onRequestClose?.();
    expect(onClose).toHaveBeenCalledTimes(2);

    find<ViewProps>(tree, "View")?.props.onAccessibilityEscape?.();
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  test("prevents backdrop and hardware-back dismissal when dismissible is false", () => {
    const onClose = mock(() => undefined);
    const tree = hostTree(
      <BackdropModal visible dismissible={false} onClose={onClose}>
        <View testID="modal-content">
          <Text>Busy</Text>
        </View>
      </BackdropModal>,
      within,
    );

    const modal = find<ModalProps>(tree, "Modal");
    expect(modal?.props.onRequestClose).toBeUndefined();
    expect(find<ViewProps>(tree, "View")?.props.onAccessibilityEscape).toBeUndefined();

    const backdrop = Option.getOrUndefined(
      Arr.findFirst(
        findAll<PressableProps>(tree, "Pressable"),
        (node) => node.props.testID === "modal-backdrop",
      ),
    );
    expect(backdrop?.props.disabled).toBe(true);
    expect(backdrop?.props.onPress).toBeUndefined();
    backdrop?.props.onPress?.();
    expect(onClose).toHaveBeenCalledTimes(0);
  });

  test("fades the scrim independently while sliding only the sheet surface", () => {
    const tree = hostTree(
      <BackdropModal
        visible
        animationType="slide"
        backdropClassName="justify-end"
        backdropStyle={{ paddingTop: 24 }}
        backdropTestID="custom-backdrop"
        scrimTestID="custom-scrim"
        onClose={() => undefined}
      >
        <View />
      </BackdropModal>,
      within,
    );

    // Native Modal must stay "none" so the scrim is never translated with the window.
    expect(find<ModalProps>(tree, "Modal")?.props.animationType).toBe("none");
    const container = find<ViewProps>(tree, "View");
    expect(container?.props.style).toMatchObject({ paddingTop: 24 });

    const animatedViews = findAll<ViewProps>(tree, "Animated.View");
    const scrim = Option.getOrUndefined(
      Arr.findFirst(animatedViews, (node) => node.props.testID === "custom-scrim"),
    );
    const surface = Option.getOrUndefined(
      Arr.findFirst(animatedViews, (node) => node.props.testID === "modal-surface"),
    );

    expect(scrim?.props.pointerEvents).toBe("none");
    expect(scrim?.props.style?.opacity).toBeDefined();
    expect(scrim?.props.style?.transform).toBeUndefined();

    expect(surface?.props.pointerEvents).toBe("box-none");
    expect(surface?.props.className).toContain("justify-end");
    expect(surface?.props.style?.opacity).toBeUndefined();
    expect(surface?.props.style?.transform).toHaveLength(1);
    expect(surface?.props.style?.transform?.[0]).toHaveProperty("translateY");

    const backdrop = find<PressableProps>(tree, "Pressable");
    expect(backdrop?.props.testID).toBe("custom-backdrop");
  });

  test("dialog presentation fades scrim and animates dialog opacity, scale, and lift", () => {
    const tree = hostTree(
      <BackdropModal visible animationType="fade" onClose={() => undefined}>
        <View />
      </BackdropModal>,
      within,
    );

    const animatedViews = findAll<ViewProps>(tree, "Animated.View");
    const scrim = Option.getOrUndefined(
      Arr.findFirst(animatedViews, (node) => node.props.testID === "modal-scrim"),
    );
    const surface = Option.getOrUndefined(
      Arr.findFirst(animatedViews, (node) => node.props.testID === "modal-surface"),
    );

    expect(scrim?.props.style?.opacity).toBeDefined();
    expect(scrim?.props.style?.transform).toBeUndefined();
    expect(surface?.props.style?.opacity).toBeDefined();
    expect(surface?.props.style?.transform).toHaveLength(2);
    expect(surface?.props.style?.transform?.[0]).toHaveProperty("translateY");
    expect(surface?.props.style?.transform?.[1]).toHaveProperty("scale");
  });

  test("scrim none drops the dim layer and fades the surface without scale or lift", () => {
    const tree = hostTree(
      <BackdropModal visible scrim="none" onClose={() => undefined}>
        <View />
      </BackdropModal>,
      within,
    );

    const animatedViews = findAll<ViewProps>(tree, "Animated.View");
    expect(Arr.map(animatedViews, (node) => node.props.testID)).toEqual(["modal-surface"]);
    expect(animatedViews[0]?.props.style?.opacity).toBeDefined();
    expect(animatedViews[0]?.props.style?.transform).toBeUndefined();
  });

  test("SearchableSelectView closes when its modal backdrop is tapped", () => {
    const onOpenChange = mock((_open: boolean) => undefined);
    const tree = hostTree(
      <SearchableSelectView
        label="Currency"
        value="CZK"
        options={[{ value: "CZK", label: "CZK" }]}
        onChange={() => undefined}
        open
        query=""
        onOpenChange={onOpenChange}
        onQueryChange={() => undefined}
      />,
      within,
    );

    const backdrop = Option.getOrUndefined(
      Arr.findFirst(
        findAll<PressableProps>(tree, "Pressable"),
        (node) => node.props.testID === "modal-backdrop",
      ),
    );
    expect(backdrop).toBeDefined();
    backdrop?.props.onPress?.();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only sheet fixture.
function MeasuredSheet() {
  const measureSheet = useMeasureSheet();
  return <View testID="measured-sheet" onLayout={measureSheet} />;
}

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only reduced-motion reader.
function ReducedMotionReader(props: { readonly testID: string }) {
  const reduced = useReducedMotion();
  return <Text testID={props.testID}>{String(reduced)}</Text>;
}

const findByTestID = (container: Element, testID: string): Element | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(
      Arr.fromIterable(container.querySelectorAll("*")),
      (el) => reactProp(el, "testID") === testID,
    ),
  );

describe("BackdropModal animation lifecycle", () => {
  const root = clientRoot();

  test("waits for first sheet measurement, uses M3 enter/exit durations, and stays mounted until exit finishes", async () => {
    const timings: Array<{ readonly toValue: number; readonly duration?: number | undefined }> = [];
    let pendingFinish: ((result: { finished: boolean }) => void) | undefined;
    const timingSpy = spyOn(Animated, "timing").mockImplementation((_value, config) => {
      if ("duration" in config && Predicate.isNumber(config.toValue)) {
        timings.push({ toValue: config.toValue, duration: config.duration });
      }
      return {
        start: (done?: (result: { finished: boolean }) => void) => {
          pendingFinish = done;
        },
        stop: () => undefined,
        reset: () => undefined,
      };
    });
    const parallelSpy = spyOn(Animated, "parallel").mockImplementation(() => ({
      start: (done?: (result: { finished: boolean }) => void) => {
        pendingFinish = done;
      },
      stop: () => undefined,
      reset: () => undefined,
    }));

    try {
      const onDismissed = mock(() => undefined);
      await root.render(
        <TestProviders>
          <BackdropModal
            visible
            animationType="slide"
            onClose={() => undefined}
            onDismissed={onDismissed}
          >
            <MeasuredSheet />
          </BackdropModal>
        </TestProviders>,
      );

      // Slide enter holds until initial layout measurement arrives so the sheet never jumps.
      expect(timings).toEqual([]);
      const sheet = findByTestID(root.container(), "measured-sheet");
      const onLayout = sheet === undefined ? undefined : reactProp(sheet, "onLayout");
      expect(Predicate.isFunction(onLayout)).toBe(true);

      await act(() => {
        if (Predicate.isFunction(onLayout)) {
          onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 480 } } });
        }
      });

      expect(timings).toEqual([
        { toValue: 1, duration: MOTION_SPEC.sheetScrim.enter.durationMs },
        { toValue: 1, duration: MOTION_SPEC.sheet.enter.durationMs },
      ]);
      const modal = root.container().querySelector("modal");
      expect(modal === null ? undefined : reactProp(modal, "visible")).toBe(true);

      // Reopening during exit must reverse cleanly and never call onDismissed.
      await act(() => {
        pendingFinish?.({ finished: true });
      });
      timings.length = 0;
      await root.render(
        <TestProviders>
          <BackdropModal
            visible={false}
            animationType="slide"
            onClose={() => undefined}
            onDismissed={onDismissed}
          >
            <MeasuredSheet />
          </BackdropModal>
        </TestProviders>,
      );

      expect(timings).toEqual([
        { toValue: 0, duration: MOTION_SPEC.sheetScrim.exit.durationMs },
        { toValue: 0, duration: MOTION_SPEC.sheet.exit.durationMs },
      ]);
      expect(modal === null ? undefined : reactProp(modal, "visible")).toBe(true);
      expect(onDismissed).toHaveBeenCalledTimes(0);

      // Mid-exit reopen cancels unmount.
      timings.length = 0;
      await root.render(
        <TestProviders>
          <BackdropModal
            visible
            animationType="slide"
            onClose={() => undefined}
            onDismissed={onDismissed}
          >
            <MeasuredSheet />
          </BackdropModal>
        </TestProviders>,
      );
      await act(() => {
        pendingFinish?.({ finished: false });
      });
      expect(modal === null ? undefined : reactProp(modal, "visible")).toBe(true);
      expect(onDismissed).toHaveBeenCalledTimes(0);
      expect(timings).toEqual([
        { toValue: 1, duration: MOTION_SPEC.sheetScrim.enter.durationMs },
        { toValue: 1, duration: MOTION_SPEC.sheet.enter.durationMs },
      ]);

      // Closing to completion unmounts and fires onDismissed once.
      await act(() => {
        pendingFinish?.({ finished: true });
      });
      timings.length = 0;
      await root.render(
        <TestProviders>
          <BackdropModal
            visible={false}
            animationType="slide"
            onClose={() => undefined}
            onDismissed={onDismissed}
          >
            <MeasuredSheet />
          </BackdropModal>
        </TestProviders>,
      );
      await act(() => {
        pendingFinish?.({ finished: true });
      });
      expect(modal === null ? undefined : reactProp(modal, "visible")).toBe(false);
      expect(onDismissed).toHaveBeenCalledTimes(1);
    } finally {
      timingSpy.mockRestore();
      parallelSpy.mockRestore();
    }
  });

  test("falls back when an unmeasured sheet never fires onLayout", async () => {
    const timings: Array<{ readonly toValue: number; readonly duration?: number | undefined }> = [];
    const timingSpy = spyOn(Animated, "timing").mockImplementation((_value, config) => {
      if ("duration" in config && Predicate.isNumber(config.toValue)) {
        timings.push({ toValue: config.toValue, duration: config.duration });
      }
      return {
        start: (done?: (result: { finished: boolean }) => void) => done?.({ finished: true }),
        stop: () => undefined,
        reset: () => undefined,
      };
    });

    try {
      await root.render(null);
      await root.render(
        <TestProviders>
          <BackdropModal
            key="unmeasured-sheet"
            visible
            animationType="slide"
            onClose={() => undefined}
          >
            <View />
          </BackdropModal>
        </TestProviders>,
      );
      expect(timings).toEqual([]);
      await act(async () => {
        await Effect.runPromise(Effect.sleep(50));
      });
      expect(timings).toEqual([
        { toValue: 1, duration: MOTION_SPEC.sheetScrim.enter.durationMs },
        { toValue: 1, duration: MOTION_SPEC.sheet.enter.durationMs },
      ]);
    } finally {
      timingSpy.mockRestore();
    }
  });

  test("falls back to short opacity fades without spatial transforms under reduced motion", async () => {
    const timings: Array<{ readonly toValue: number; readonly duration?: number | undefined }> = [];
    let emitReduceMotion: ((enabled: boolean) => void) | undefined;
    let reduceMotionSubscriptions = 0;
    const deferredInitial = Promise.withResolvers<boolean>();
    const initialSpy = spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(
      () => deferredInitial.promise,
    );
    const listenerSpy = spyOn(AccessibilityInfo, "addEventListener").mockImplementation(
      (event, listener) => {
        if (event === "reduceMotionChanged") {
          reduceMotionSubscriptions += 1;
          emitReduceMotion = (enabled) => {
            Reflect.apply(listener, undefined, [enabled]);
          };
        }
        return { remove: () => undefined };
      },
    );
    const timingSpy = spyOn(Animated, "timing").mockImplementation((_value, config) => {
      if ("duration" in config && Predicate.isNumber(config.toValue)) {
        timings.push({ toValue: config.toValue, duration: config.duration });
      }
      return {
        start: (done?: (result: { finished: boolean }) => void) => done?.({ finished: true }),
        stop: () => undefined,
        reset: () => undefined,
      };
    });

    try {
      await root.render(null);
      await root.render(
        <TestProviders>
          <BackdropModal
            key="reduced-motion-sheet"
            visible
            animationType="slide"
            onClose={() => undefined}
          >
            <View />
          </BackdropModal>
          <ReducedMotionReader testID="reduced-reader-1" />
          <ReducedMotionReader testID="reduced-reader-2" />
        </TestProviders>,
      );

      // All mounted consumers share one AccessibilityInfo subscription.
      expect(reduceMotionSubscriptions).toBe(1);

      await act(() => {
        emitReduceMotion?.(true);
      });
      // A late initial query resolution must not clobber the live reduceMotionChanged event.
      await act(async () => {
        deferredInitial.resolve(false);
        await Effect.runPromise(Effect.sleep(10));
      });

      const surface = findByTestID(root.container(), "modal-surface");
      const style = surface === undefined ? undefined : reactProp(surface, "style");
      expect(style).toHaveProperty("opacity");
      expect(style).not.toHaveProperty("transform");
      expect(findByTestID(root.container(), "reduced-reader-1")?.textContent).toBe("true");
      expect(findByTestID(root.container(), "reduced-reader-2")?.textContent).toBe("true");
      expect(timings.at(-2)).toEqual({
        toValue: 1,
        duration: MOTION_SPEC.sheetScrim.reducedEnter.durationMs,
      });
      expect(timings.at(-1)).toEqual({
        toValue: 1,
        duration: MOTION_SPEC.sheet.reducedEnter.durationMs,
      });
    } finally {
      deferredInitial.resolve(false);
      initialSpy.mockRestore();
      listenerSpy.mockRestore();
      timingSpy.mockRestore();
    }
  });
});
