import { describe, expect, spyOn, test } from "bun:test";
import {
  markMasters,
  planSplashReveal,
  SPLASH_REVEAL_DURATION_MS,
  sampleSplashReveal,
} from "@kvitbit/brand";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { act } from "react";
import { AccessibilityInfo, Animated } from "react-native";
import { clientRoot, waitForRender } from "../testing/client-root";
import { manualFrames } from "../testing/frame-driver";
import { TestProviders } from "../testing/providers";
import * as ThemeContext from "../theme/theme-context";
import { SplashRevealOverlay } from "./splash-reveal-overlay";
import { REVEAL_FADE_MS, toMatrix } from "./splash-reveal-paint";

const root = clientRoot();
const WIDTH = 360;
const HEIGHT = 740;

type Done = (result: { finished: boolean }) => void;

interface Recorded {
  readonly matrix?: readonly number[];
  readonly opacity?: number;
}

/** Calls a host element's React `onLayout`, which Happy DOM never fires. */
const fireLayout = (node: Element | undefined = document.createElement("div")) =>
  act(() => {
    const keys = Arr.filter(Reflect.ownKeys(node), Predicate.isString);
    const key = Arr.findFirst(keys, Str.startsWith("__reactProps"));
    const props: unknown = Option.match(key, {
      onNone: () => undefined,
      onSome: (k) => Reflect.get(node, k),
    });
    const onLayout: unknown = props instanceof Object ? Reflect.get(props, "onLayout") : undefined;
    if (onLayout instanceof Function) {
      Reflect.apply(onLayout, undefined, [
        { nativeEvent: { layout: { width: WIDTH, height: HEIGHT } } },
      ]);
    }
  });

const tags = (name: string) => Arr.fromIterable(root.container().querySelectorAll(name));

const record = (): Map<Element, Recorded[]> => {
  const recorded = new Map<Element, Recorded[]>();
  for (const node of tags("g, rect, path, line")) {
    const calls: Recorded[] = [];
    recorded.set(node, calls);
    Object.assign(node, { setNativeProps: (props: Recorded) => calls.push(props) });
  }
  return recorded;
};

const reduceMotion = (enabled: boolean) =>
  spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(() =>
    Effect.runPromise(Effect.succeed(enabled)),
  );

describe("SplashRevealOverlay", () => {
  test("starts on the static splash, then drives the 950ms reveal without re-rendering", async () => {
    const reducedSpy = reduceMotion(false);
    const frames = manualFrames();
    const themeSpy = spyOn(ThemeContext, "useAppTheme");
    const events: string[] = [];
    const appScale = new Animated.Value(1);

    try {
      await root.render(
        <TestProviders>
          <SplashRevealOverlay
            entry="updating"
            appScale={appScale}
            onFirstFrame={() => events.push("first-frame")}
            onDone={() => events.push("done")}
          />
        </TestProviders>,
      );
      // Before layout: the static canonical mark and the "Updating…" caption, as the loader left them.
      expect(Arr.map(tags("path"), (el) => el.getAttribute("d"))).toEqual([
        ...markMasters.light.paths,
      ]);
      expect(root.container().textContent).toContain("Updating…");

      await fireLayout(root.container().firstElementChild ?? undefined);
      await waitForRender({
        label: "kinetic scene",
        attempts: 40,
        check: () => tags("clippath").length === 1,
      });
      await fireLayout(tags("svg").at(-1)?.parentElement ?? undefined);
      expect(events).toEqual(["first-frame"]);

      const recorded = record();
      const renders = themeSpy.mock.calls.length;
      // The first frame only stamps time; three steady 16ms frames then start the clock,
      // and every later frame advances it by 16ms.
      const framesTo = (u: number) => Math.round((u * SPLASH_REVEAL_DURATION_MS) / 16);
      const elapsedU = (count: number) => (count * 16) / SPLASH_REVEAL_DURATION_MS;
      const holdFrames = framesTo(0.65);
      frames.step(3 + holdFrames, 16);
      expect(themeSpy.mock.calls.length).toBe(renders);

      const layout = planSplashReveal({
        master: "light",
        width: WIDTH,
        height: HEIGHT,
        markSize: 160,
      });
      const flood = Arr.findFirst(
        tags("rect"),
        (el) => el.getAttribute("width") === String(layout.sMax),
      );
      const floodCalls = Option.match(flood, {
        onNone: () => [],
        onSome: (el) => recorded.get(el) ?? [],
      });
      expect(floodCalls.at(-1)).toEqual({ matrix: toMatrix(layout.frame) });

      const slashFrames = framesTo(0.15);
      frames.step(slashFrames, 16);
      expect(appScale.valueOf()).toBeCloseTo(
        sampleSplashReveal({ layout, progress: elapsedU(holdFrames + slashFrames) }).appScale,
        9,
      );

      await act(() => frames.step(framesTo(0.3), 16));
      expect(events).toEqual(["first-frame", "done"]);
      expect(appScale.valueOf()).toBeCloseTo(1, 9);
    } finally {
      reducedSpy.mockRestore();
      frames.restore();
      themeSpy.mockRestore();
      await root.render(null);
    }
  });

  test("fades crisply under reduced motion", async () => {
    const reducedSpy = reduceMotion(true);
    const fades: number[] = [];
    const timingSpy = spyOn(Animated, "timing").mockImplementation((_value, config) => {
      fades.push(config.duration ?? 0);
      return {
        start: (done?: Done) => done?.({ finished: true }),
        stop: () => undefined,
        reset: () => undefined,
      };
    });
    const events: string[] = [];
    try {
      await root.render(
        <TestProviders>
          <SplashRevealOverlay
            entry="splash"
            onFirstFrame={() => events.push("first-frame")}
            onDone={() => events.push("done")}
          />
        </TestProviders>,
      );
      expect(root.container().textContent).not.toContain("Updating…");
      await fireLayout(root.container().firstElementChild ?? undefined);
      await waitForRender({ label: "fade", attempts: 40, check: () => events.length === 2 });
      expect(events).toEqual(["first-frame", "done"]);
      expect(fades).toEqual([REVEAL_FADE_MS]);
      expect(tags("clippath")).toHaveLength(0);
    } finally {
      reducedSpy.mockRestore();
      timingSpy.mockRestore();
      await root.render(null);
    }
  });
});
