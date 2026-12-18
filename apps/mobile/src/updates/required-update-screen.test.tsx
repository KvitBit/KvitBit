import { describe, expect, mock, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReactElement } from "react";
import * as React from "react";
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from "react-native";
import { clientRoot } from "../testing/client-root";
import { allText, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { SPLASH_LOADER_OFFSET_X } from "./launch-update";
import { LaunchUpdateScreen } from "./launch-update-screen";
import { RequiredUpdateScreen } from "./required-update-screen";
import { SPLASH_MARK_HEIGHT } from "./splash-surface";
import type { UpdateActivity } from "./update-activity";
import { IndeterminateProgress } from "./update-status";

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;
const root = clientRoot();

describe("RequiredUpdateScreen", () => {
  test("offers update and a direct download without a dismiss action", () => {
    const onAccept = mock(() => undefined);
    const onFallback = mock(() => undefined);
    const tree = hostTree(
      <RequiredUpdateScreen onAccept={onAccept} onFallback={onFallback} />,
      within,
    );
    expect(allText(tree)).toContain("Update Kvitbit to continue.");
    expect(allText(tree)).toContain("Update");
    expect(allText(tree)).toContain("Download in browser");
    const buttons = findAll<{ onPress: () => void }>(tree, "Pressable");
    expect(buttons).toHaveLength(2);
    buttons[0]?.props.onPress();
    buttons[1]?.props.onPress();
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  test("consumes Android hardware Back while the required screen is mounted", async () => {
    const remove = mock(() => undefined);
    const add = spyOn(BackHandler, "addEventListener").mockReturnValue({ remove });
    try {
      await root.render(within(<RequiredUpdateScreen onAccept={() => undefined} />));
      const [event, onBack] = add.mock.calls[0] ?? [];
      expect(event).toBe("hardwareBackPress");
      expect(onBack === undefined ? undefined : Reflect.apply(onBack, undefined, [])).toBe(true);
      await root.render(null);
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      add.mockRestore();
    }
  });

  test("announces progress and hides actions while downloading", () => {
    const tree = hostTree(
      <RequiredUpdateScreen
        activity={{ kind: "downloading", fraction: 0.75 }}
        onAccept={() => undefined}
        onFallback={() => undefined}
      />,
      within,
    );
    expect(allText(tree)).toContain("Downloading update…");
    expect(findAll(tree, "Pressable")).toHaveLength(0);
    const progress = Arr.findFirst(
      findAll<{ accessibilityValue?: unknown }>(tree, "View"),
      (node) => node.props.accessibilityValue !== undefined,
    );
    expect(Option.getOrUndefined(progress)?.props.accessibilityValue).toEqual({
      min: 0,
      max: 100,
      now: 75,
    });
  });

  test("shows preparation status while the update is working", () => {
    const tree = hostTree(
      <RequiredUpdateScreen activity={{ kind: "working" }} onAccept={() => undefined} />,
      within,
    );
    expect(allText(tree)).toContain("Preparing update…");
    expect(findAll(tree, "Pressable")).toHaveLength(0);
  });

  test.each([
    ["permission", "Allow Kvitbit to install apps in Android settings.", "Open settings"],
    ["error", "The update failed.", "Try again"],
  ] as const)("shows %s status and the available action", (kind, message, action) => {
    const onAccept = mock(() => undefined);
    const tree = hostTree(<RequiredUpdateScreen activity={{ kind }} onAccept={onAccept} />, within);
    expect(allText(tree)).toContain(message);
    const buttons = findAll<{ onPress: () => void }>(tree, "Pressable");
    expect(allText(tree)).toContain(action);
    expect(buttons).toHaveLength(1);
    buttons[0]?.props.onPress();
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  test("animates the logo only while progress is being made", () => {
    const hasProgressLogo = (activity: UpdateActivity | undefined): boolean => {
      const tree = hostTree(
        <RequiredUpdateScreen activity={activity} onAccept={() => undefined} />,
        within,
      );
      const offset = Arr.findFirst(findAll<StyledProps>(tree, "View"), (node) =>
        isMarkOffset(flatStyle(node.props.style)),
      );
      return Arr.some(
        findAll<{ accessibilityRole?: string }>(Option.getOrUndefined(offset), "View"),
        (node) => node.props.accessibilityRole === "progressbar",
      );
    };

    expect(hasProgressLogo(undefined)).toBe(false);
    expect(hasProgressLogo({ kind: "idle" })).toBe(false);
    expect(hasProgressLogo({ kind: "permission" })).toBe(false);
    expect(hasProgressLogo({ kind: "error" })).toBe(false);
    expect(hasProgressLogo({ kind: "working" })).toBe(true);
    expect(hasProgressLogo({ kind: "downloading", fraction: 0.4 })).toBe(true);
  });

  test("tints the logo bit red only in the error state", () => {
    const tintOpacity = (activity: UpdateActivity | undefined): number | undefined => {
      const tree = hostTree(
        <RequiredUpdateScreen activity={activity} onAccept={() => undefined} />,
        within,
      );
      const tint = Arr.findFirst(
        findAll<{ opacity?: number }>(tree, "G"),
        (node) => node.props.opacity !== undefined,
      );
      return Option.getOrUndefined(tint)?.props.opacity;
    };

    expect(tintOpacity(undefined)).toBe(0);
    expect(tintOpacity({ kind: "idle" })).toBe(0);
    expect(tintOpacity({ kind: "working" })).toBe(0);
    expect(tintOpacity({ kind: "downloading", fraction: 0.4 })).toBe(0);
    expect(tintOpacity({ kind: "permission" })).toBe(0);
    expect(tintOpacity({ kind: "error" })).toBe(1);
  });
});

interface StyledProps {
  readonly style?: StyleProp<ViewStyle>;
  readonly children?: React.ReactNode;
}

const isMarkOffset = Schema.is(
  Schema.Struct({
    transform: Schema.Array(Schema.Struct({ translateX: Schema.Literal(SPLASH_LOADER_OFFSET_X) })),
  }),
);
const isSized = Schema.is(Schema.Struct({ height: Schema.Finite }));
const flatStyle = (style: StyleProp<ViewStyle>): ViewStyle => StyleSheet.flatten(style) ?? {};

/** Flattened styles of the host views from the root down to the loader's offset view. */
const pathToMark = (node: React.ReactNode): ViewStyle[] | undefined => {
  if (!React.isValidElement<StyledProps>(node)) return;
  const style = flatStyle(node.props.style);
  if (isMarkOffset(style)) return [style];
  for (const child of React.Children.toArray(node.props.children)) {
    const rest = pathToMark(child);
    if (rest !== undefined) return [style, ...rest];
  }
};

/** Rendered heights in document order; the first is the loader's Svg, the rest viewBox units. */
const heights = (node: React.ReactNode): readonly number[] => {
  if (!React.isValidElement<StyledProps>(node)) return [];
  const own = isSized(node.props) ? [node.props.height] : [];
  return [...own, ...Arr.flatMap(React.Children.toArray(node.props.children), heights)];
};

const layoutOnly = ({ backgroundColor: _, ...layout }: ViewStyle) => layout;

const states: ReadonlyArray<UpdateActivity | undefined> = [
  undefined,
  { kind: "idle" },
  { kind: "working" },
  { kind: "downloading", fraction: 0.4 },
  { kind: "permission" },
  { kind: "error" },
];

describe("RequiredUpdateScreen layout", () => {
  test("pins the mark to the splash position LaunchUpdateScreen uses in every state", () => {
    const splash = pathToMark(hostTree(<LaunchUpdateScreen />, within));
    expect(splash).toBeDefined();
    for (const activity of states) {
      const tree = hostTree(
        <RequiredUpdateScreen
          activity={activity}
          onAccept={() => undefined}
          onFallback={() => undefined}
        />,
        within,
      );
      const path = pathToMark(tree) ?? [];
      // Same chain (full-window fill, centered anchor, loader offset) with no padding,
      // margin or scroll container that the copy below could shift.
      expect(Arr.map(path, layoutOnly)).toEqual(Arr.map(splash ?? [], layoutOnly));
      expect(path[0]).toMatchObject(StyleSheet.absoluteFill);
      expect(path[1]).toMatchObject({
        ...StyleSheet.absoluteFill,
        alignItems: "center",
        justifyContent: "center",
      });
      const offset = Arr.findFirst(findAll<StyledProps>(tree, "View"), (node) =>
        isMarkOffset(flatStyle(node.props.style)),
      );
      expect(offset.pipe(Option.getOrUndefined, heights)[0]).toBe(SPLASH_MARK_HEIGHT);
    }
  });

  test("lays copy and actions out below the mark's bottom edge, outside its anchor", () => {
    const tree = hostTree(
      <RequiredUpdateScreen activity={{ kind: "error" }} onAccept={() => undefined} />,
      within,
    );
    const scroll = findAll<StyledProps>(tree, "ScrollView");
    expect(scroll).toHaveLength(1);
    expect(flatStyle(scroll[0]?.props.style)).toMatchObject({
      position: "absolute",
      top: "50%",
      marginTop: SPLASH_MARK_HEIGHT / 2,
      left: 0,
      right: 0,
      bottom: 0,
    });
    expect(pathToMark(scroll[0])).toBeUndefined();
    expect(allText(scroll[0])).toContain("The update failed.");
  });

  test("IndeterminateProgress renders a static bar without looping under reduced motion", async () => {
    const loopSpy = spyOn(Animated, "loop");
    let emitReduceMotion: ((enabled: boolean) => void) | undefined;
    const listenerSpy = spyOn(AccessibilityInfo, "addEventListener").mockImplementation(
      (event, listener) => {
        if (event === "reduceMotionChanged") {
          emitReduceMotion = (enabled) => {
            Reflect.apply(listener, undefined, [enabled]);
          };
        }
        return { remove: () => undefined };
      },
    );
    const animatedViews = () =>
      Arr.filter(
        Arr.fromIterable(root.container().querySelectorAll("*")),
        (el) => Str.toLowerCase(el.tagName) === "animated.view",
      );
    try {
      await root.render(null);
      await root.render(within(<IndeterminateProgress label="Installing update" />));
      expect(loopSpy).toHaveBeenCalledTimes(1);
      expect(animatedViews()).toHaveLength(1);

      loopSpy.mockClear();
      await React.act(() => {
        emitReduceMotion?.(true);
      });
      expect(loopSpy).toHaveBeenCalledTimes(0);
      expect(animatedViews()).toHaveLength(0);
    } finally {
      loopSpy.mockRestore();
      listenerSpy.mockRestore();
    }
  });
});
