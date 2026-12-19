import { describe, expect, spyOn, test } from "bun:test";
import {
  LOADER_INTRO_MS,
  LOADER_REST_FRAME,
  LOADER_SETTLE_MS,
  LOADER_UNIT_CYCLE_MS,
  type LoaderFrame,
  loaderRunClock,
  type MarkMaster,
  markMasters,
  planLoaderSettleFrom,
  sampleLoaderRunFrame,
  sampleLoaderSettleFrame,
} from "@kvitbit/brand";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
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
  readonly opacity?: number | undefined;
  readonly style?: {
    readonly opacity?: number | undefined;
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
    const frames = manualFrames();

    try {
      await root.render(
        <TestProviders>
          <MarkLoader master="light" label="Loading" />
        </TestProviders>,
      );
      finishIntro(frames);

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

      const expected = sampleLoaderRunFrame({
        master: "light",
        runMs: LOADER_INTRO_MS + progress * LOADER_UNIT_CYCLE_MS,
      });
      const chevron = Arr.fromIterable(root.container().querySelectorAll("path")).at(-1);
      expect(chevron).toBeDefined();
      const chevronCalls = chevron === undefined ? [] : (recorded.get(chevron) ?? []);
      expect(chevronCalls[0]).toEqual({ matrix: [1, 0, 0, 1, expected.chevronX, 0] });

      // Web platform path uses WebSvgElement's style.transform payload.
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
      frames.restore();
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
      finishIntro(frames);
      const recorded = recordNativeProps();
      const loopProgress = 0.41;
      loopClock?.setValue(loopProgress);
      await root.render(loader(true));

      const plan = planLoaderSettleFrom({
        master: "light",
        clock: loaderRunClock(LOADER_INTRO_MS + loopProgress * LOADER_UNIT_CYCLE_MS),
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

  test.each(["light", "dark"] satisfies MarkMaster[])(
    "first frame is the canonical mark the native splash shows, then eases into the loop (%s)",
    async (master) => {
      let loopStarted = false;
      // The preload stubs Animated.loop; record when the loader starts it.
      const loopSpy = spyOn(Animated, "loop").mockImplementation(() => ({
        start: () => {
          loopStarted = true;
        },
        stop: () => undefined,
        reset: () => undefined,
      }));
      const frames = manualFrames();
      // Record every setNativeProps call from mount on, including the effect's first frame.
      const applied = new Map<Element, NativePropsPayload[]>();
      const record = spyOnSetNativeProps(applied);
      try {
        await root.render(
          <TestProviders>
            <MarkLoader master={master} label="Updating" />
          </TestProviders>,
        );
        const nodes = loaderNodes();
        expect(frameOf(nodes, renderedTranslation)).toEqual(LOADER_REST_FRAME);
        expect(frameOf(nodes, appliedTranslation(applied, 0))).toEqual(LOADER_REST_FRAME);

        // Busy first frames hold the mark; the intro then plays frame-paced into the loop.
        frames.step(3, 16);
        expect(frameOf(nodes, appliedTranslation(applied, -1))).toEqual(LOADER_REST_FRAME);
        expect(loopStarted).toBe(false);
        finishIntro(frames);
        expect(loopStarted).toBe(true);
        expect(frameOf(nodes, appliedTranslation(applied, -1))).toEqual(
          sampleLoaderRunFrame({ master, runMs: LOADER_INTRO_MS }),
        );
      } finally {
        record.mockRestore();
        frames.restore();
        loopSpy.mockRestore();
        await root.render(null);
      }
    },
  );

  test("settles from the middle of the intro onto the canonical mark", async () => {
    let loopStarted = false;
    const loopSpy = spyOn(Animated, "loop").mockImplementation(() => ({
      start: () => {
        loopStarted = true;
      },
      stop: () => undefined,
      reset: () => undefined,
    }));
    const frames = manualFrames();
    const settledCalls: string[] = [];
    const loader = (settling: boolean) => (
      <TestProviders>
        <MarkLoader
          master="dark"
          settling={settling}
          onSettled={() => {
            settledCalls.push("settled");
          }}
        />
      </TestProviders>
    );
    try {
      await root.render(loader(false));
      const recorded = recordNativeProps();
      // Progress starts on the 4th frame (3 steady 16ms frames): 21 steps of 16ms = 336ms.
      frames.step(24, 16);
      const nodes = loaderNodes();
      const running = frameOf(nodes, appliedTranslation(recorded, -1));
      expect(running).toEqual(sampleLoaderRunFrame({ master: "dark", runMs: 336 }));
      await root.render(loader(true));
      frames.step(1, 16);
      // The settle starts on the frame the intro left.
      expect(frameOf(nodes, appliedTranslation(recorded, -1))).toEqual(running);
      await act(() => frames.step(40, 16));
      expect(frameOf(nodes, appliedTranslation(recorded, -1))).toEqual(
        sampleLoaderSettleFrame({
          plan: planLoaderSettleFrom({ master: "dark", clock: loaderRunClock(336) }),
          settleMs: LOADER_SETTLE_MS,
        }),
      );
      expect(settledCalls).toEqual(["settled"]);

      // The settle stopped the intro: stepping past its end applies nothing and starts no loop.
      const appliedSoFar = Arr.reduce(
        Arr.fromIterable(recorded.values()),
        0,
        (n, c) => n + c.length,
      );
      frames.step(Math.ceil(LOADER_INTRO_MS / 16), 16);
      expect(loopStarted).toBe(false);
      expect(Arr.reduce(Arr.fromIterable(recorded.values()), 0, (n, c) => n + c.length)).toBe(
        appliedSoFar,
      );
    } finally {
      frames.restore();
      loopSpy.mockRestore();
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

  test("stays static on the canonical mark when animating is false, and settles smoothly on stop", async () => {
    let loopClock: Animated.Value | undefined;
    let loopStarts = 0;
    const timingSpy = spyOn(Animated, "timing").mockImplementation((value, config) => {
      if (config.duration === LOADER_UNIT_CYCLE_MS && value instanceof Animated.Value) {
        loopClock = value;
      }
      return { start: () => undefined, stop: () => undefined, reset: () => undefined };
    });
    const loopSpy = spyOn(Animated, "loop").mockImplementation(() => ({
      start: () => {
        loopStarts += 1;
      },
      stop: () => undefined,
      reset: () => undefined,
    }));
    const frames = manualFrames();
    const applied = new Map<Element, NativePropsPayload[]>();
    const record = spyOnSetNativeProps(applied);
    const settledCalls: string[] = [];
    const loader = (animating: boolean) => (
      <TestProviders>
        <MarkLoader
          master="dark"
          animating={animating}
          onSettled={() => {
            settledCalls.push("settled");
          }}
        />
      </TestProviders>
    );

    try {
      await root.render(loader(false));
      const nodes = loaderNodes();
      expect(frameOf(nodes, renderedTranslation)).toEqual(LOADER_REST_FRAME);
      // Stepping frames while static must neither move the mark nor start the loop.
      frames.step(40, 16);
      expect(frameOf(nodes, appliedTranslation(applied, -1))).toEqual(LOADER_REST_FRAME);
      expect(loopStarts).toBe(0);

      // Starting animation eases out of the canonical mark into the loop.
      await root.render(loader(true));
      expect(frameOf(nodes, appliedTranslation(applied, -1))).toEqual(LOADER_REST_FRAME);
      finishIntro(frames);
      expect(loopStarts).toBe(1);

      const loopProgress = 0.41;
      loopClock?.setValue(loopProgress);
      const running = sampleLoaderRunFrame({
        master: "dark",
        runMs: LOADER_INTRO_MS + loopProgress * LOADER_UNIT_CYCLE_MS,
      });
      expect(frameOf(nodes, appliedTranslation(applied, -1))).toEqual(running);

      // Stopping animation settles smoothly back onto the canonical mark without firing onSettled.
      await root.render(loader(false));
      const plan = planLoaderSettleFrom({
        master: "dark",
        clock: loaderRunClock(LOADER_INTRO_MS + loopProgress * LOADER_UNIT_CYCLE_MS),
      });
      frames.step(11, 16);
      expect(frameOf(nodes, appliedTranslation(applied, -1))).toEqual(
        sampleLoaderSettleFrame({ plan, settleMs: 160 }),
      );
      frames.step(40, 16);
      expect(frameOf(nodes, appliedTranslation(applied, -1))).toEqual(
        sampleLoaderSettleFrame({ plan, settleMs: LOADER_SETTLE_MS }),
      );
      expect(settledCalls).toEqual([]);

      // Restarting after settle begins cleanly from the canonical mark again.
      await root.render(loader(true));
      expect(frameOf(nodes, appliedTranslation(applied, -1))).toEqual(LOADER_REST_FRAME);
      finishIntro(frames);
      expect(loopStarts).toBe(2);
    } finally {
      record.mockRestore();
      frames.restore();
      loopSpy.mockRestore();
      timingSpy.mockRestore();
      await root.render(null);
    }
  });

  test("does not pulse under reduced motion when animating is false", async () => {
    const isReducedSpy = spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(() =>
      Effect.runPromise(Effect.succeed(true)),
    );
    const timingSpy = spyOn(Animated, "timing").mockImplementation(() => ({
      start: () => undefined,
      stop: () => undefined,
      reset: () => undefined,
    }));

    try {
      await root.render(
        <TestProviders>
          <MarkLoader master="dark" animating={false} />
        </TestProviders>,
      );
      await waitForRender({
        label: "static reduced-motion mark",
        attempts: 40,
        check: () => root.container().querySelectorAll("mask").length === 0,
      });
      expect(timingSpy).not.toHaveBeenCalled();
    } finally {
      isReducedSpy.mockRestore();
      timingSpy.mockRestore();
      await root.render(null);
    }
  });

  test("smoothly tints the bit red from loading to error and untints on retry", async () => {
    let loopClock: Animated.Value | undefined;
    const timingSpy = spyOn(Animated, "timing").mockImplementation((value, config) => {
      if (config.duration === LOADER_UNIT_CYCLE_MS && value instanceof Animated.Value) {
        loopClock = value;
      }
      return { start: () => undefined, stop: () => undefined, reset: () => undefined };
    });
    const loopSpy = spyOn(Animated, "loop").mockImplementation(() => ({
      start: () => undefined,
      stop: () => undefined,
      reset: () => undefined,
    }));
    const frames = manualFrames();
    const applied = new Map<Element, NativePropsPayload[]>();
    const record = spyOnSetNativeProps(applied);
    const loader = (animating: boolean, tone: "default" | "error") => (
      <TestProviders>
        <MarkLoader master="dark" animating={animating} tone={tone} />
      </TestProviders>
    );

    try {
      await root.render(loader(true, "default"));
      const tintGroup = at(root.container().querySelector("svg > g")?.children, 3);
      expect(tintGroup.getAttribute("opacity")).toBe("0");
      finishIntro(frames);
      loopClock?.setValue(0.41);

      // Loading -> error: tint fades 0 -> 1 in lockstep with settle, tracking only the parked bit.
      await root.render(loader(false, "error"));
      const plan = planLoaderSettleFrom({
        master: "dark",
        clock: loaderRunClock(LOADER_INTRO_MS + 0.41 * LOADER_UNIT_CYCLE_MS),
      });
      expect(tintGroup.children).toHaveLength(1);
      const tintRide = at(tintGroup.children, 0);
      frames.step(11, 16);
      const midIn = applied.get(tintGroup)?.at(-1)?.opacity;
      expect(midIn).toBeGreaterThan(0);
      expect(midIn).toBeLessThan(1);
      expect(applied.get(tintRide)?.at(-1)).toEqual({
        matrix: [
          1,
          0,
          0,
          1,
          sampleLoaderSettleFrame({ plan, settleMs: 160 }).units[plan.parkedUnit].rideX,
          0,
        ],
      });

      frames.step(40, 16);
      expect(applied.get(tintGroup)?.at(-1)?.opacity).toBe(1);

      // Error -> loading: tint fades 1 -> 0 smoothly as the loader restarts.
      await root.render(loader(true, "default"));
      frames.step(11, 16);
      const midOut = applied.get(tintGroup)?.at(-1)?.opacity;
      expect(midOut).toBeGreaterThan(0);
      expect(midOut).toBeLessThan(1);

      frames.step(40, 16);
      expect(applied.get(tintGroup)?.at(-1)?.opacity).toBe(0);
    } finally {
      record.mockRestore();
      frames.restore();
      loopSpy.mockRestore();
      timingSpy.mockRestore();
      await root.render(null);
    }
  });

  test("tints the static bit red under reduced motion when tone is error", async () => {
    const isReducedSpy = spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(() =>
      Effect.runPromise(Effect.succeed(true)),
    );
    try {
      await root.render(
        <TestProviders>
          <MarkLoader master="light" animating={false} tone="error" />
        </TestProviders>,
      );
      await waitForRender({
        label: "reduced-motion error mark",
        attempts: 40,
        check: () => root.container().querySelectorAll("mask").length === 0,
      });
      const paths = Arr.fromIterable(root.container().querySelectorAll("path"));
      expect(paths).toHaveLength(3);
      expect(paths[2]?.getAttribute("fill")).toBe("#B91C1C");

      await root.render(
        <TestProviders>
          <MarkLoader master="light" animating={false} tone="success" />
        </TestProviders>,
      );
      const successPaths = Arr.fromIterable(root.container().querySelectorAll("path"));
      expect(successPaths[2]?.getAttribute("fill")).toBe("#006D37");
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

const finishIntro = (frames: ReturnType<typeof manualFrames>): void => {
  frames.step(4 + Math.ceil(LOADER_INTRO_MS / 16), 16);
};

interface LoaderDomNodes {
  readonly divots: readonly [Element, Element];
  readonly notches: readonly [Element, Element];
  readonly chevronMask: Element;
  readonly stemRecoil: Element;
  readonly chevron: Element;
  readonly units: readonly (readonly [Element, Element, Element])[];
}

const at = (list: Iterable<Element> | undefined, index: number): Element => {
  const el = list === undefined ? undefined : Arr.fromIterable(list)[index];
  if (el === undefined) throw new Error(`missing loader node ${index}`);
  return el;
};

/** The transformed nodes of AnimatedPushFuseMark, by their place in the SVG. */
const loaderNodes = (): LoaderDomNodes => {
  const container = root.container();
  const [stemMask, rightMask] = Arr.fromIterable(container.querySelectorAll("mask"));
  const stemRects = stemMask?.querySelectorAll("rect");
  const ink = container.querySelector("svg > g");
  const groups = ink?.children;
  const units = Arr.map(
    Arr.fromIterable(at(groups, 2).children),
    (unit) => [unit, at(unit.children, 0), at(unit.children, 1)] as const,
  );
  return {
    divots: [at(stemRects, 1), at(stemRects, 2)],
    notches: [at(stemRects, 3), at(stemRects, 4)],
    chevronMask: at(rightMask?.querySelectorAll("path"), 0),
    stemRecoil: at(groups, 0),
    chevron: at(groups, 1),
    units,
  };
};

type Translation = (node: Element) => readonly [number, number];

const RenderedTranslation = Schema.Struct({
  transform: Schema.Tuple([
    Schema.Struct({ translateX: Schema.Finite }),
    Schema.Struct({ translateY: Schema.Finite }),
  ]),
});

/** Translation from the `transform` prop React rendered (the first painted frame). */
const renderedTranslation: Translation = (node) => {
  // React DOM keeps each host node's current props under a `__reactProps$<id>` key.
  const props = Arr.findFirst(
    Arr.filter(Reflect.ownKeys(node), Predicate.isString),
    Str.startsWith("__reactProps$"),
  ).pipe(
    Option.flatMap((key) =>
      Schema.decodeUnknownOption(RenderedTranslation)(Reflect.get(node, key)),
    ),
  );
  if (Option.isNone(props)) throw new Error("node rendered no translation");
  const [{ translateX }, { translateY }] = props.value.transform;
  return [translateX, translateY];
};

/** Translation from the `index`-th (negative: from the end) setNativeProps call on the node. */
const appliedTranslation =
  (calls: Map<Element, NativePropsPayload[]>, index: number): Translation =>
  (node) => {
    const matrix = calls.get(node)?.at(index)?.matrix;
    if (matrix === undefined) throw new Error("no applied frame");
    return [matrix[4] ?? Number.NaN, matrix[5] ?? Number.NaN];
  };

const frameOf = (nodes: LoaderDomNodes, translation: Translation): LoaderFrame => {
  const point = (node: Element) => {
    const [x, y] = translation(node);
    return { x, y };
  };
  const chevronX = translation(nodes.chevron)[0];
  const unit = ([ride, half1, half2]: readonly [Element, Element, Element]) => ({
    rideX: translation(ride)[0],
    half1X: translation(half1)[0],
    half2X: translation(half2)[0],
  });
  const [u0, u1, u2] = nodes.units;
  if (u0 === undefined || u1 === undefined || u2 === undefined) throw new Error("missing unit");
  return {
    chevronX,
    stemRecoilX: translation(nodes.stemRecoil)[0],
    divots: [point(nodes.divots[0]), point(nodes.divots[1])],
    notches: [point(nodes.notches[0]), point(nodes.notches[1])],
    units: [unit(u0), unit(u1), unit(u2)],
  };
};

/** Records setNativeProps on every element, from before the first render. */
const spyOnSetNativeProps = (calls: Map<Element, NativePropsPayload[]>) => {
  const proto = globalThis.Element.prototype;
  const previous = Object.getOwnPropertyDescriptor(proto, "setNativeProps");
  Object.defineProperty(proto, "setNativeProps", {
    configurable: true,
    writable: true,
    value(this: Element, props: NativePropsPayload) {
      calls.set(this, [...(calls.get(this) ?? []), props]);
    },
  });
  return {
    mockRestore: () => {
      if (previous === undefined) Reflect.deleteProperty(proto, "setNativeProps");
      else Object.defineProperty(proto, "setNativeProps", previous);
    },
  };
};
