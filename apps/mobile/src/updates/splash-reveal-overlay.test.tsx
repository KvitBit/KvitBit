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
import * as Native from "react-native";
import { AccessibilityInfo, Animated } from "react-native";
import { clientRoot, waitForRender } from "../testing/client-root";
import { manualFrames } from "../testing/frame-driver";
import { TestProviders } from "../testing/providers";
import * as ThemeContext from "../theme/theme-context";
import { SplashRevealOverlay } from "./splash-reveal-overlay";
import { REVEAL_FADE_MS, toMatrix } from "./splash-reveal-paint";

const root = clientRoot();
const WIDTH = 360;
const HEIGHT = 747;

type Done = (result: { finished: boolean }) => void;

interface Recorded {
  readonly matrix?: readonly number[];
  readonly opacity?: number;
}

const hostProps = (node: Element | undefined = document.createElement("div")) => {
  const keys = Arr.filter(Reflect.ownKeys(node), Predicate.isString);
  const key = Arr.findFirst(keys, Str.startsWith("__reactProps"));
  return Option.match(key, {
    onNone: () => undefined,
    onSome: (k): unknown => Reflect.get(node, k),
  });
};

/** Calls a host element's React `onLayout`, which Happy DOM never fires. */
const fireLayout = (node: Element | undefined) =>
  act(() => {
    const props = hostProps(node);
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
    const scaleWrites = spyOn(appScale, "setValue");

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

      // 747 dp at 3x needs a 1121 px bitmap. Numeric SVG heights truncate to
      // 373 dp, leaving two physical pixels uncovered at each end after scaling.
      const surface = tags("svg").at(-1);
      expect(surface?.getAttribute("width")).toBe("50%");
      expect(surface?.getAttribute("height")).toBe(`${(1121 / 2241) * 100}%`);
      expect(surface?.getAttribute("viewBox")).toBe("0 0 360 747");
      expect(hostProps(surface?.parentElement ?? undefined)).toMatchObject({
        style: expect.arrayContaining([
          { transform: [{ scaleX: 2 }, { scaleY: expect.closeTo(2241 / 1121, 10) }] },
        ]),
      });
      const recorded = record();
      const renders = themeSpy.mock.calls.length;
      // The first frame only stamps time; three steady 16ms frames then start the clock,
      // and every later frame advances it by 16ms.
      const framesTo = (u: number) => Math.round((u * SPLASH_REVEAL_DURATION_MS) / 16);
      const elapsedU = (count: number) => (count * 16) / SPLASH_REVEAL_DURATION_MS;
      const holdFrames = framesTo(0.65);
      frames.step(3 + holdFrames, 16);
      expect(themeSpy.mock.calls.length).toBe(renders);
      expect(scaleWrites).toHaveBeenCalledTimes(1);
      // A translucent SVG group costs a full-screen Android bitmap on every redraw.
      expect(tags("g[opacity]")).toHaveLength(0);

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
      const seams = tags("path[opacity]");
      const half = layout.sMax / 2;
      const seam = (x: number) => `M${x} ${-half} V${half}`;
      expect(Arr.map(seams, (path) => path.getAttribute("d"))).toEqual([
        seam(-87.5),
        Arr.join(Arr.map([-361.5, 49.5, 186.5, 323.5, -224.5], seam), " "),
      ]);
      for (const path of seams) {
        const writes = recorded.get(path) ?? [];
        expect(Arr.some(writes, (write) => (write.opacity ?? 0) > 0)).toBe(true);
        expect(writes.at(-1)?.opacity).toBe(0);
      }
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
      scaleWrites.mockRestore();
      themeSpy.mockRestore();
      await root.render(null);
    }
  });

  test("a theme change restarts the faded update caption with the mark", async () => {
    const reducedSpy = reduceMotion(false);
    const frames = manualFrames();
    const scheme = spyOn(Native, "useColorScheme").mockReturnValue("light");
    const render = () =>
      root.render(
        <TestProviders>
          <SplashRevealOverlay entry="updating" onDone={() => undefined} />
        </TestProviders>,
      );
    const writes = spyOn(Animated.Value.prototype, "setValue");
    try {
      await render();
      await fireLayout(root.container().firstElementChild ?? undefined);
      await waitForRender({
        label: "kinetic scene",
        attempts: 40,
        check: () => tags("clippath").length === 1,
      });
      await fireLayout(tags("svg").at(-1)?.parentElement ?? undefined);
      frames.step(19, 16);
      expect(writes.mock.calls.at(-1)).toEqual([14]);
      scheme.mockReturnValue("dark");
      await render();
      expect(tags("path")[0]?.getAttribute("d")).toBe(markMasters.dark.paths[0]);
      expect(writes.mock.calls.slice(-2)).toEqual([[1], [0]]);
    } finally {
      writes.mockRestore();
      scheme.mockRestore();
      reducedSpy.mockRestore();
      frames.restore();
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

  test("starts the post-update bit green, fades it to brand ink as it expands, and keeps the flood brand ink", async () => {
    const reducedSpy = reduceMotion(false);
    const frames = manualFrames();
    try {
      await root.render(
        <TestProviders>
          <SplashRevealOverlay entry="updating" onDone={() => undefined} />
        </TestProviders>,
      );
      expect(tags("path")[2]?.getAttribute("fill")).toBe("#006D37");
      await fireLayout(root.container().firstElementChild ?? undefined);
      await waitForRender({
        label: "updating kinetic scene",
        attempts: 40,
        check: () => tags("clippath").length === 1,
      });
      await fireLayout(tags("svg").at(-1)?.parentElement ?? undefined);
      const recorded = record();
      const tintRect = Arr.findFirst(tags("rect"), (el) => el.getAttribute("fill") === "#006D37");
      expect(Option.getOrUndefined(tintRect)?.getAttribute("opacity")).toBe("1");

      // Mid-expansion (u ≈ 0.45): tint is fading out smoothly.
      const expandFrames = Math.round((0.45 * SPLASH_REVEAL_DURATION_MS) / 16);
      frames.step(3 + expandFrames, 16);
      const midOpacity = Option.match(tintRect, {
        onNone: () => undefined,
        onSome: (el) => recorded.get(el)?.at(-1)?.opacity,
      });
      expect(midOpacity).toBeGreaterThan(0);
      expect(midOpacity).toBeLessThan(1);

      // By flood (u ≈ 0.65): tint is fully gone and flood stays monochrome brand ink.
      const toFlood = Math.round((0.2 * SPLASH_REVEAL_DURATION_MS) / 16);
      frames.step(toFlood, 16);
      const floodOpacity = Option.match(tintRect, {
        onNone: () => undefined,
        onSome: (el) => recorded.get(el)?.at(-1)?.opacity,
      });
      expect(floodOpacity).toBe(0);

      const updatingLayout = planSplashReveal({
        master: "light",
        width: WIDTH,
        height: HEIGHT,
        markSize: 160,
      });
      const updatingFlood = Arr.findFirst(
        tags("rect"),
        (el) => el.getAttribute("width") === String(updatingLayout.sMax),
      );
      expect(Option.getOrUndefined(updatingFlood)?.getAttribute("fill")).toBe("#111111");

      await root.render(null);
      await root.render(
        <TestProviders>
          <SplashRevealOverlay entry="splash" onDone={() => undefined} />
        </TestProviders>,
      );
      expect(tags("path")[2]?.getAttribute("fill")).toBe("#111111");
    } finally {
      reducedSpy.mockRestore();
      frames.restore();
      await root.render(null);
    }
  });
});
