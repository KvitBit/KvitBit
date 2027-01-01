import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { clientRoot } from "../testing/client-root";
import { TestProviders } from "../testing/providers";
import { TestWindowDimensions } from "../testing/window-dimensions";
import { InfoHint } from "./info-hint";
import {
  type AnchorRect,
  computeTooltipPlacement,
  normalizeAnchorRect,
  TOOLTIP_ANCHOR_GAP,
  TOOLTIP_EDGE_MARGIN,
  TOOLTIP_MAX_WIDTH,
} from "./info-hint-placement";

const root = clientRoot();
const readProps = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));
const readPopoverStyle = Schema.decodeUnknownOption(
  Schema.Struct({
    left: Schema.optional(Schema.Finite),
    top: Schema.optional(Schema.Finite),
    bottom: Schema.optional(Schema.Finite),
    maxWidth: Schema.optional(Schema.Finite),
    maxHeight: Schema.optional(Schema.Finite),
  }),
);

const hostProp = (element: Element | null, name: string) => {
  const host = Option.getOrThrow(Option.fromNullishOr(element));
  const key = Arr.findFirst(Rec.keys(host), (k) => Str.startsWith("__reactProps$")(k));
  return Option.flatMap(key, (k) => readProps(Reflect.get(host, k))).pipe(
    Option.map((props) => props[name]),
    Option.getOrThrow,
  );
};

const call = (element: Element | null, handler: string, ...args: ReadonlyArray<unknown>) =>
  act(() => {
    const fn = Option.some(hostProp(element, handler)).pipe(
      Option.filter(Predicate.isFunction),
      Option.getOrThrow,
    );
    Reflect.apply(fn, undefined, args);
  });

const dynamicPopoverStyle = (popover: Element | null) => {
  const styleProp = hostProp(popover, "style");
  const entry = Arr.isArray(styleProp) ? styleProp[1] : undefined;
  return Option.getOrThrow(readPopoverStyle(entry));
};

const readExpanded = Schema.decodeUnknownOption(Schema.Struct({ expanded: Schema.Boolean }));
const query = (selector: string) => root.container().querySelector(selector);

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const NOTCH_INSETS = { top: 48, right: 20, bottom: 34, left: 16 };

const attachMeasureInWindow = (triggerButton: Element | null, getRect: () => AnchorRect) => {
  const triggerHost = Option.getOrThrow(Option.fromNullishOr(triggerButton?.parentElement));
  Object.defineProperty(triggerHost, "measureInWindow", {
    configurable: true,
    value: (cb: (x: number, y: number, w: number, h: number) => void) => {
      const rect = getRect();
      cb(rect.x, rect.y, rect.width, rect.height);
    },
  });
};

describe("normalizeAnchorRect", () => {
  test("rejects non-finite and zero-sized rects", () => {
    expect(normalizeAnchorRect({ x: 0, y: 0, width: 0, height: 0 })).toBeNull();
    expect(normalizeAnchorRect({ x: Number.NaN, y: 10, width: 24, height: 24 })).toBeNull();
    expect(
      normalizeAnchorRect({ x: 10, y: Number.POSITIVE_INFINITY, width: 24, height: 24 }),
    ).toBeNull();
    expect(normalizeAnchorRect({ x: 12, y: 34, width: 24, height: 24 })).toEqual({
      x: 12,
      y: 34,
      width: 24,
      height: 24,
    });
  });
});

describe("computeTooltipPlacement", () => {
  test("clamps a right-edge trigger inside the horizontal safe bounds instead of overflowing", () => {
    const window = { width: 390, height: 844 };
    const anchor: AnchorRect = { x: 340, y: 180, width: 24, height: 24 };
    const placement = computeTooltipPlacement({
      anchor,
      window,
      insets: ZERO_INSETS,
      size: { width: 320, height: 72 },
    });

    expect(placement.side).toBe("below");
    expect(placement.maxWidth).toBe(TOOLTIP_MAX_WIDTH);
    expect(placement.left).toBe(window.width - TOOLTIP_EDGE_MARGIN - 320);
    expect(placement.left + 320).toBeLessThanOrEqual(window.width - TOOLTIP_EDGE_MARGIN);
    expect(placement.top).toBe(anchor.y + anchor.height + TOOLTIP_ANCHOR_GAP);
  });

  test("clamps a left-edge trigger inside the left safe-area inset", () => {
    const window = { width: 390, height: 844 };
    const anchor: AnchorRect = { x: 8, y: 180, width: 24, height: 24 };
    const placement = computeTooltipPlacement({
      anchor,
      window,
      insets: NOTCH_INSETS,
      size: { width: 240, height: 60 },
    });

    expect(placement.left).toBe(NOTCH_INSETS.left + TOOLTIP_EDGE_MARGIN);
    expect(placement.top).toBe(anchor.y + anchor.height + TOOLTIP_ANCHOR_GAP);
  });

  test("centers horizontally over a mid-screen trigger on wide viewports", () => {
    const window = { width: 1024, height: 768 };
    const anchor: AnchorRect = { x: 500, y: 200, width: 24, height: 24 };
    const placement = computeTooltipPlacement({
      anchor,
      window,
      insets: ZERO_INSETS,
      size: { width: 200, height: 48 },
    });

    expect(placement.side).toBe("below");
    expect(placement.left).toBe(412);
    expect(placement.top).toBe(200 + 24 + TOOLTIP_ANCHOR_GAP);
  });

  test("flips above the trigger when near the bottom edge", () => {
    const window = { width: 390, height: 844 };
    const anchor: AnchorRect = { x: 320, y: 760, width: 24, height: 24 };
    const placement = computeTooltipPlacement({
      anchor,
      window,
      insets: NOTCH_INSETS,
      size: { width: 280, height: 80 },
    });

    expect(placement.side).toBe("above");
    expect(placement.top).toBeUndefined();
    expect(placement.bottom).toBe(window.height - (anchor.y - TOOLTIP_ANCHOR_GAP));
    expect(placement.left + 280).toBeLessThanOrEqual(
      window.width - NOTCH_INSETS.right - TOOLTIP_EDGE_MARGIN,
    );
  });

  test("caps maxWidth on very narrow viewports and stays inside safe bounds for every corner", () => {
    const viewports = [
      { width: 280, height: 480 },
      { width: 390, height: 844 },
      { width: 844, height: 320 },
    ];
    const anchors: ReadonlyArray<AnchorRect | null> = [
      null,
      { x: 0, y: 0, width: 24, height: 24 },
      { x: 260, y: 10, width: 24, height: 24 },
      { x: 140, y: 150, width: 24, height: 24 },
      { x: 360, y: 820, width: 24, height: 24 },
      { x: 820, y: 300, width: 24, height: 24 },
    ];
    const sizes = [null, { width: 120, height: 44 }, { width: 320, height: 180 }];

    for (const window of viewports) {
      for (const anchor of anchors) {
        for (const size of sizes) {
          const p = computeTooltipPlacement({ anchor, window, insets: NOTCH_INSETS, size });
          const minLeft = NOTCH_INSETS.left + TOOLTIP_EDGE_MARGIN;
          const maxRight = window.width - NOTCH_INSETS.right - TOOLTIP_EDGE_MARGIN;
          const minTop = NOTCH_INSETS.top + TOOLTIP_EDGE_MARGIN;
          const minBottom = NOTCH_INSETS.bottom + TOOLTIP_EDGE_MARGIN;
          const maxBottom = window.height - minBottom;
          const effectiveW = size !== null ? Math.min(size.width, p.maxWidth) : p.maxWidth;

          expect(p.maxWidth).toBeLessThanOrEqual(maxRight - minLeft);
          expect(p.left).toBeGreaterThanOrEqual(minLeft);
          expect(p.left + effectiveW).toBeLessThanOrEqual(maxRight + 0.01);

          const topEdge = p.top ?? window.height - (p.bottom ?? 0) - p.maxHeight;
          const bottomEdge =
            p.top !== undefined ? p.top + p.maxHeight : window.height - (p.bottom ?? 0);
          expect(p.top !== undefined || p.bottom !== undefined).toBe(true);
          expect(topEdge).toBeGreaterThanOrEqual(minTop - 0.01);
          expect(bottomEdge).toBeLessThanOrEqual(maxBottom + 0.01);
        }
      }
    }
  });
});

describe("InfoHint", () => {
  test("floats inside a transparent BackdropModal anchored to the measured trigger and dismisses on backdrop tap", async () => {
    let measuredRect: AnchorRect = { x: 340, y: 180, width: 24, height: 24 };
    const renderHint = (width = 390, height = 844) =>
      root.render(
        <TestProviders>
          <TestWindowDimensions.Provider value={{ width, height, scale: 2, fontScale: 1 }}>
            <SafeAreaInsetsContext.Provider value={NOTCH_INSETS}>
              <InfoHint
                testID="bank-mail-feed-info"
                label="Automatic payment detection"
                text="Send transaction notification emails from your bank to match payments automatically."
              />
            </SafeAreaInsetsContext.Provider>
          </TestWindowDimensions.Provider>
        </TestProviders>,
      );

    await renderHint();

    // Closed by default: no Modal and no inline hint text in the layout tree.
    expect(query("Modal")).toBeNull();
    expect(root.container().textContent ?? "").not.toContain("Send transaction notification");

    const triggerButton = query('[testid="bank-mail-feed-info"]');
    attachMeasureInWindow(triggerButton, () => measuredRect);

    await call(triggerButton, "onPress");

    const modal = query("Modal");
    expect(modal).not.toBeNull();
    expect(hostProp(modal, "visible")).toBe(true);
    expect(hostProp(modal, "statusBarTranslucent")).toBe(true);
    expect(hostProp(modal, "navigationBarTranslucent")).toBe(true);
    expect(
      Option.getOrThrow(readExpanded(hostProp(triggerButton, "accessibilityState"))).expanded,
    ).toBe(true);

    const popover = query('[testid="bank-mail-feed-info-popover"]');
    const content = query('[testid="bank-mail-feed-info-content"]');
    expect(popover).not.toBeNull();
    expect(content).not.toBeNull();
    expect(popover?.textContent).toContain("Send transaction notification emails");

    // Simulate onLayout reporting the natural inner content size (outer adds 2dp border).
    await call(content, "onLayout", { nativeEvent: { layout: { width: 318, height: 70 } } });
    expect(dynamicPopoverStyle(popover)).toMatchObject({
      left: 390 - NOTCH_INSETS.right - TOOLTIP_EDGE_MARGIN - 320,
      top: 180 + 24 + TOOLTIP_ANCHOR_GAP,
      maxWidth: TOOLTIP_MAX_WIDTH,
    });

    // Re-measure when the trigger moves near the bottom on window resize: flips above.
    measuredRect = { x: 340, y: 760, width: 24, height: 24 };
    await renderHint(390, 840);
    expect(dynamicPopoverStyle(query('[testid="bank-mail-feed-info-popover"]'))).toMatchObject({
      bottom: 840 - (760 - TOOLTIP_ANCHOR_GAP),
    });

    // Tapping outside on the backdrop closes the floating tooltip.
    const backdrop = query('[testid="bank-mail-feed-info-backdrop"]');
    await call(backdrop, "onPress");
    expect(query("Modal")).toBeNull();
    expect(
      Option.getOrThrow(readExpanded(hostProp(triggerButton, "accessibilityState"))).expanded,
    ).toBe(false);
  });

  test("flips above when natural text height exceeds space below without Yoga maxHeight capping it", async () => {
    // 390x844 with notch insets: maxBottom = 798, minTop = 60.
    // Anchor at y=600 (h=24) leaves 166dp below (> 120dp estimate) and 532dp above.
    const anchor: AnchorRect = { x: 340, y: 600, width: 24, height: 24 };
    await root.render(
      <TestProviders>
        <TestWindowDimensions.Provider value={{ width: 390, height: 844, scale: 2, fontScale: 2 }}>
          <SafeAreaInsetsContext.Provider value={NOTCH_INSETS}>
            <InfoHint
              key="tall-hint"
              testID="tall-hint"
              text="Long bank hint text that wraps to 240dp at 2x accessibility font scale."
            />
          </SafeAreaInsetsContext.Provider>
        </TestWindowDimensions.Provider>
      </TestProviders>,
    );

    const triggerButton = query('[testid="tall-hint"]');
    attachMeasureInWindow(triggerButton, () => anchor);
    await call(triggerButton, "onPress");

    // Pass 1 (before measurement): maxHeight must stay unset so Yoga reports the natural 238dp height.
    const pass1Style = dynamicPopoverStyle(query('[testid="tall-hint-popover"]'));
    expect(pass1Style.maxHeight).toBeUndefined();
    const naturalHeight = 238;
    const yogaReportedHeight =
      pass1Style.maxHeight !== undefined
        ? Math.min(naturalHeight, pass1Style.maxHeight - 2)
        : naturalHeight;
    await call(query('[testid="tall-hint-content"]'), "onLayout", {
      nativeEvent: { layout: { width: 318, height: yogaReportedHeight } },
    });

    // Pass 2: measured 240dp > 166dp below -> flips above with full room (532dp) and no ScrollView.
    const pass2Style = dynamicPopoverStyle(query('[testid="tall-hint-popover"]'));
    expect(pass2Style.top).toBeUndefined();
    expect(pass2Style.bottom).toBe(844 - (anchor.y - TOOLTIP_ANCHOR_GAP));
    expect(pass2Style.maxHeight).toBeGreaterThanOrEqual(240);
    expect(query('[testid="tall-hint-scroll"]')).toBeNull();
  });

  test("wraps hint content in a ScrollView when natural height exceeds the entire safe viewport", async () => {
    const anchor: AnchorRect = { x: 400, y: 120, width: 24, height: 24 };
    await root.render(
      <TestProviders>
        <TestWindowDimensions.Provider value={{ width: 844, height: 320, scale: 2, fontScale: 2 }}>
          <SafeAreaInsetsContext.Provider value={NOTCH_INSETS}>
            <InfoHint
              key="huge-hint"
              testID="huge-hint"
              text="Very tall accessibility-scaled hint content."
            />
          </SafeAreaInsetsContext.Provider>
        </TestWindowDimensions.Provider>
      </TestProviders>,
    );

    const triggerButton = query('[testid="huge-hint"]');
    attachMeasureInWindow(triggerButton, () => anchor);
    await call(triggerButton, "onPress");

    await call(query('[testid="huge-hint-content"]'), "onLayout", {
      nativeEvent: { layout: { width: 318, height: 400 } },
    });

    const style = dynamicPopoverStyle(query('[testid="huge-hint-popover"]'));
    expect(style.maxHeight).toBeLessThanOrEqual(320 - NOTCH_INSETS.top - NOTCH_INSETS.bottom - 24);
    expect(query('[testid="huge-hint-scroll"]')).not.toBeNull();
  });

  test("preserves measured height and stays inside viewport on rotation when onLayout does not re-fire", async () => {
    let measuredRect: AnchorRect = { x: 340, y: 600, width: 24, height: 24 };
    const renderHint = (width: number, height: number) =>
      root.render(
        <TestProviders>
          <TestWindowDimensions.Provider value={{ width, height, scale: 2, fontScale: 1 }}>
            <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
              <InfoHint
                key="rotate-hint"
                testID="rotate-hint"
                text="Long bank hint that stays 300dp tall across portrait and landscape."
              />
            </SafeAreaInsetsContext.Provider>
          </TestWindowDimensions.Provider>
        </TestProviders>,
      );

    await renderHint(390, 844);
    const triggerButton = query('[testid="rotate-hint"]');
    attachMeasureInWindow(triggerButton, () => measuredRect);
    await call(triggerButton, "onPress");

    await call(query('[testid="rotate-hint-content"]'), "onLayout", {
      nativeEvent: { layout: { width: 318, height: 298 } },
    });

    // Rotate 390x844 -> 844x390: maxWidth stays 320 so RN does not re-fire onLayout.
    measuredRect = { x: 600, y: 250, width: 24, height: 24 };
    await renderHint(844, 390);

    const rotatedStyle = dynamicPopoverStyle(query('[testid="rotate-hint-popover"]'));
    expect(rotatedStyle.maxHeight).toBeDefined();
    expect(rotatedStyle.bottom).toBeDefined();
    const bottomOffset = rotatedStyle.bottom ?? 0;
    const maxHeight = rotatedStyle.maxHeight ?? 0;
    const topEdge = 390 - bottomOffset - Math.min(300, maxHeight);
    expect(topEdge).toBeGreaterThanOrEqual(TOOLTIP_EDGE_MARGIN);
    expect(390 - bottomOffset).toBeLessThanOrEqual(390 - TOOLTIP_EDGE_MARGIN);
  });

  test("provides accessible VoiceOver dismiss via content activation and accessibility escape", async () => {
    await root.render(
      <TestProviders>
        <TestWindowDimensions.Provider value={{ width: 390, height: 844, scale: 2, fontScale: 1 }}>
          <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
            <InfoHint key="a11y-hint" testID="a11y-hint" text="Accessible hint text" />
          </SafeAreaInsetsContext.Provider>
        </TestWindowDimensions.Provider>
      </TestProviders>,
    );

    // Dismiss via accessible content button press.
    await call(query('[testid="a11y-hint"]'), "onPress");
    const content = query('[testid="a11y-hint-content"]');
    expect(hostProp(content, "accessibilityRole")).toBe("button");
    expect(hostProp(content, "accessibilityLabel")).toBe("Accessible hint text");
    await call(content, "onPress");
    expect(query("Modal")).toBeNull();

    // Dismiss via VoiceOver escape gesture.
    await call(query('[testid="a11y-hint"]'), "onPress");
    await call(query('[testid="a11y-hint-popover"]'), "onAccessibilityEscape");
    expect(query("Modal")).toBeNull();
  });

  test("falls back to centered placement when measureInWindow is unavailable and closes on onRequestClose", async () => {
    await root.render(
      <TestProviders>
        <TestWindowDimensions.Provider value={{ width: 390, height: 844, scale: 2, fontScale: 1 }}>
          <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
            <InfoHint key="fallback-hint" testID="fallback-hint" text="Fallback hint text" />
          </SafeAreaInsetsContext.Provider>
        </TestWindowDimensions.Provider>
      </TestProviders>,
    );

    await call(query('[testid="fallback-hint"]'), "onPress");
    const modal = query("Modal");
    expect(modal).not.toBeNull();
    expect(query('[testid="fallback-hint-popover"]')?.textContent).toBe("Fallback hint text");

    await call(modal, "onRequestClose");
    expect(query("Modal")).toBeNull();
  });
});
