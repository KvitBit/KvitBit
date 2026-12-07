import { describe, expect, spyOn, test } from "bun:test";
import {
  LOADER_SETTLE_MS,
  LOADER_UNIT_CYCLE_MS,
  markMasters,
  planLoaderSettle,
  sampleLoaderFrame,
  sampleLoaderSettleFrame,
} from "@kvitbit/brand";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { act } from "react";
import { AccessibilityInfo, Animated, Platform } from "react-native";
import { clientRoot, waitForRender } from "../testing/client-root";
import { manualFrames } from "../testing/frame-driver";
import { TestProviders } from "../testing/providers";
import * as ThemeContext from "../theme/theme-context";
import { MarkLoader } from "./brand-loader";

const root = clientRoot();

interface NativePropsPayload {
  readonly matrix?: readonly number[] | undefined;
  readonly style?: {
    readonly transform?: readonly (
      | { readonly translateX: number }
      | { readonly translateY: number }
    )[];
  };
}

describe("MarkLoader runtime behavior", () => {
  test("switches to StaticCanonicalMark with opacity pulse when reduce motion is enabled", async () => {
    const emitReduceMotion: Array<(enabled: boolean) => void> = [];
    const isReducedSpy = spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(() =>
      Effect.runPromise(Effect.succeed(true)),
    );
    const addListenerSpy = spyOn(AccessibilityInfo, "addEventListener").mockImplementation(
      (event, handler) => {
        if (event === "reduceMotionChanged") {
          emitReduceMotion.push((enabled) => {
            Reflect.apply(handler, undefined, [enabled]);
          });
        }
        return { remove: () => undefined };
      },
    );
    const timingCalls: Array<{
      readonly useNativeDriver?: boolean | undefined;
      readonly toValue?: unknown;
    }> = [];
    const timingSpy = spyOn(Animated, "timing").mockImplementation((_value, config) => {
      timingCalls.push({ useNativeDriver: config.useNativeDriver, toValue: config.toValue });
      return {
        start: (done?: (result: { finished: boolean }) => void) => done?.({ finished: true }),
        stop: () => undefined,
        reset: () => undefined,
      };
    });

    try {
      await root.render(
        <TestProviders>
          <MarkLoader master="dark" label="Syncing" />
        </TestProviders>,
      );

      await waitForRender({
        label: "StaticCanonicalMark under reduced motion",
        attempts: 40,
        check: () => root.container().querySelectorAll("mask").length === 0,
      });

      const paths = Arr.map(Arr.fromIterable(root.container().querySelectorAll("path")), (el) =>
        el.getAttribute("d"),
      );
      expect(paths).toEqual([...markMasters.dark.paths]);
      expect(
        Arr.some(
          Arr.fromIterable(root.container().querySelectorAll("*")),
          (el) => Str.toLowerCase(el.tagName) === "animated.view",
        ),
      ).toBe(true);
      expect(Arr.some(timingCalls, (c) => c.useNativeDriver === true && c.toValue === 0.42)).toBe(
        true,
      );

      // Toggling reduce motion off dynamically restores the animated conveyor masks.
      await act(() => {
        for (const emit of emitReduceMotion) emit(false);
      });
      await waitForRender({
        label: "animated loader after disabling reduced motion",
        attempts: 40,
        check: () => root.container().querySelectorAll("mask").length === 2,
      });

      // Toggling reduce motion back on restores the static canonical mark.
      await act(() => {
        for (const emit of emitReduceMotion) emit(true);
      });
      await waitForRender({
        label: "StaticCanonicalMark after re-enabling reduced motion",
        attempts: 40,
        check: () => root.container().querySelectorAll("mask").length === 0,
      });
    } finally {
      isReducedSpy.mockRestore();
      addListenerSpy.mockRestore();
      timingSpy.mockRestore();
      await root.render(null);
    }
  });

  test("advances animation frames via setNativeProps without re-rendering React", async () => {
    let clockValue: Animated.Value | undefined;
    const timingSpy = spyOn(Animated, "timing").mockImplementation((value, config) => {
      if (config.duration === LOADER_UNIT_CYCLE_MS && value instanceof Animated.Value) {
        clockValue = value;
      }
      return {
        start: () => undefined,
        stop: () => undefined,
        reset: () => undefined,
      };
    });

    const useAppThemeSpy = spyOn(ThemeContext, "useAppTheme");

    try {
      await root.render(
        <TestProviders>
          <MarkLoader master="light" label="Loading" />
        </TestProviders>,
      );

      const rendersAfterMount = useAppThemeSpy.mock.calls.length;
      expect(rendersAfterMount).toBeGreaterThanOrEqual(1);
      expect(clockValue).toBeDefined();

      const recorded = new Map<Element, Array<NativePropsPayload>>();
      for (const node of Arr.fromIterable(root.container().querySelectorAll("g, rect, path"))) {
        const calls: Array<NativePropsPayload> = [];
        recorded.set(node, calls);
        Object.assign(node, {
          setNativeProps: (props: NativePropsPayload) => {
            calls.push(props);
          },
        });
      }

      const progress = 0.35;
      clockValue?.setValue(progress);
      clockValue?.setValue(0.62);

      // Frame ticks must not trigger any React re-renders.
      expect(useAppThemeSpy.mock.calls.length).toBe(rendersAfterMount);

      const expected = sampleLoaderFrame({
        master: "light",
        elapsedMs: progress * LOADER_UNIT_CYCLE_MS,
      });
      const chevron = Arr.fromIterable(root.container().querySelectorAll("path")).at(-1);
      expect(chevron).toBeDefined();
      const chevronCalls = chevron === undefined ? [] : (recorded.get(chevron) ?? []);
      expect(chevronCalls[0]).toEqual({ matrix: [1, 0, 0, 1, expected.chevronX, 0] });

      // Web platform path uses WebShape's style.transform payload.
      const prevOs = Platform.OS;
      Object.assign(Platform, { OS: "web" });
      try {
        clockValue?.setValue(progress);
        expect(chevronCalls.at(-1)).toEqual({
          style: { transform: [{ translateX: expected.chevronX }, { translateY: 0 }] },
        });
      } finally {
        Object.assign(Platform, { OS: prevOs });
      }
    } finally {
      useAppThemeSpy.mockRestore();
      timingSpy.mockRestore();
      await root.render(null);
    }
  });

  test("settles from the running frame onto the canonical mark, then reports once", async () => {
    let loopClock: Animated.Value | undefined;
    const timingSpy = spyOn(Animated, "timing").mockImplementation((value, config) => {
      if (config.duration === LOADER_UNIT_CYCLE_MS && value instanceof Animated.Value) {
        loopClock = value;
      }
      return { start: () => undefined, stop: () => undefined, reset: () => undefined };
    });
    const frames = manualFrames();
    const settledCalls: string[] = [];
    const onSettled = () => {
      settledCalls.push("settled");
    };
    const loader = (settling: boolean) => (
      <TestProviders>
        <MarkLoader master="light" label="Updating" settling={settling} onSettled={onSettled} />
      </TestProviders>
    );

    try {
      await root.render(loader(false));
      const recorded = recordNativeProps();
      const loopProgress = 0.41;
      loopClock?.setValue(loopProgress);
      await root.render(loader(true));

      const plan = planLoaderSettle({
        master: "light",
        elapsedMs: loopProgress * LOADER_UNIT_CYCLE_MS,
      });
      // First frame starts the clock at 0, then ten 16ms frames.
      frames.step(11, 16);
      const midway = sampleLoaderSettleFrame({ plan, settleMs: 160 });
      const chevron = Arr.fromIterable(root.container().querySelectorAll("path")).at(-1);
      const chevronCalls = chevron === undefined ? [] : (recorded.get(chevron) ?? []);
      expect(chevronCalls.at(-1)).toEqual({ matrix: [1, 0, 0, 1, midway.chevronX, 0] });
      expect(settledCalls).toEqual([]);

      await act(() => frames.step(40, 16));
      expect(chevronCalls.at(-1)).toEqual({ matrix: [1, 0, 0, 1, 0, 0] });
      expect(settledCalls).toEqual(["settled"]);
      expect(LOADER_SETTLE_MS).toBeLessThanOrEqual(50 * 16);
    } finally {
      frames.restore();
      timingSpy.mockRestore();
      await root.render(null);
    }
  });

  test("settles at once under reduced motion", async () => {
    const isReducedSpy = spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(() =>
      Effect.runPromise(Effect.succeed(true)),
    );
    const settledCalls: string[] = [];
    try {
      await root.render(
        <TestProviders>
          <MarkLoader
            master="dark"
            settling
            onSettled={() => {
              settledCalls.push("settled");
            }}
          />
        </TestProviders>,
      );
      await waitForRender({
        label: "reduced-motion settle",
        attempts: 40,
        check: () => root.container().querySelectorAll("mask").length === 0,
      });
      expect(settledCalls).toEqual(["settled"]);
    } finally {
      isReducedSpy.mockRestore();
      await root.render(null);
    }
  });
});

const recordNativeProps = (): Map<Element, NativePropsPayload[]> => {
  const recorded = new Map<Element, NativePropsPayload[]>();
  for (const node of Arr.fromIterable(root.container().querySelectorAll("g, rect, path"))) {
    const calls: NativePropsPayload[] = [];
    recorded.set(node, calls);
    Object.assign(node, {
      setNativeProps: (props: NativePropsPayload) => {
        calls.push(props);
      },
    });
  }
  return recorded;
};
