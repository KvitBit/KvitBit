import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Remote } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import type { ReactElement } from "react";
import { Keyboard } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { findAll, hostTree } from "../testing/element-tree";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";
import { TestProviders } from "../testing/providers";
import { isRefreshing } from "./refreshing";
import { NO_TAB_BAR, TabBarClearance, type TabBarMetrics } from "./tab-bar-clearance";
import { Text } from "./text";

mock.module("expo-router", () => expoRouterStandIn());

const { Screen } = await import("./screen");

interface PaddedProps {
  readonly style?: { readonly paddingBottom?: number };
  readonly contentContainerStyle?: { readonly paddingBottom?: number };
  readonly edges?: ReadonlyArray<string>;
}

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
// iPhone home indicator and an Android 3-button navigation bar.
const HOME_INDICATOR = { top: 59, right: 0, bottom: 34, left: 0 };
const BUTTON_NAV = { top: 24, right: 0, bottom: 48, left: 0 };
const DOCKED: TabBarMetrics = { dockTop: 86, content: 110 };

const render = (tabBar: TabBarMetrics, screen: ReactElement, insets = NO_INSETS) =>
  hostTree(
    <TestProviders locale="en">
      <SafeAreaInsetsContext.Provider value={insets}>
        <TabBarClearance.Provider value={tabBar}>{screen}</TabBarClearance.Provider>
      </SafeAreaInsetsContext.Provider>
    </TestProviders>,
  );

const edges = (tree: ReturnType<typeof render>) =>
  findAll<PaddedProps>(tree, "SafeAreaView")[0]?.props.edges;
const contentPad = (tree: ReturnType<typeof render>) =>
  findAll<PaddedProps>(tree, "ScrollView")[0]?.props.contentContainerStyle?.paddingBottom;
const paddedViews = (tree: ReturnType<typeof render>, paddingBottom: number) =>
  Arr.filter(
    findAll<PaddedProps>(tree, "View"),
    (v) => v.props.style?.paddingBottom === paddingBottom,
  );

test("pull-to-refresh stays quiet on first load and tracks a reload of visible content", () => {
  const onRefresh = mock(() => undefined);
  const control = (state: Remote<unknown, unknown>) => {
    const tree = render(
      NO_TAB_BAR,
      <Screen onRefresh={onRefresh} refreshing={isRefreshing(state)}>
        <Text>row</Text>
      </Screen>,
    );
    interface Scroll {
      readonly refreshControl: ReactElement<{ refreshing: boolean; onRefresh: () => void }>;
    }
    return findAll<Scroll>(tree, "ScrollView")[0]?.props.refreshControl.props;
  };
  const initial = Remote.load(Remote.idle);
  expect(control(initial)?.refreshing).toBe(false);
  const ready = Remote.succeed(initial, "row");
  control(ready)?.onRefresh();
  expect(onRefresh).toHaveBeenCalledTimes(1);
  const reload = Remote.load(ready);
  expect(control(reload)?.refreshing).toBe(true);
  expect(control(Remote.succeed(reload, "updated"))?.refreshing).toBe(false);
});

describe("Screen dock clearance", () => {
  test("pads scroll content by the dock clearance and leaves the bottom inset to it", () => {
    const tree = render(
      DOCKED,
      <Screen title="List" verticalAlign="center">
        <Text>row</Text>
      </Screen>,
    );
    const scroll = findAll<PaddedProps>(tree, "ScrollView")[0];
    expect(scroll?.props.contentContainerStyle?.paddingBottom).toBe(110);
    expect(findAll<PaddedProps>(tree, "SafeAreaView")[0]?.props.edges).toEqual([
      "top",
      "left",
      "right",
    ]);
  });

  test("pads a pinned footer by dockTop + 12 dp so its bottom gap matches its top padding", () => {
    const tree = render(
      DOCKED,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
    );
    expect(
      findAll<PaddedProps>(tree, "ScrollView")[0]?.props.contentContainerStyle,
    ).toBeUndefined();
    expect(paddedViews(tree, 86 + 12)).toHaveLength(1);
  });

  test("leaves the bottom inset to the dock instead of adding it again", () => {
    const tree = render(
      DOCKED,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
      HOME_INDICATOR,
    );
    expect(paddedViews(tree, 86 + 12)).toHaveLength(1);
    expect(paddedViews(tree, 86 + 12 + 34)).toHaveLength(0);
    expect(edges(tree)).toEqual(["top", "left", "right"]);
  });
});

describe("Screen without the dock (wide layout, keyboard up, outside the workspace tabs)", () => {
  test("keeps a top-aligned screen's pinned footer above the home indicator", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Capture receipt" footer={<Text>Upload</Text>}>
        <Text>form</Text>
      </Screen>,
      HOME_INDICATOR,
    );
    // The footer's surface reaches the window bottom; its actions sit 12 dp above the inset.
    expect(paddedViews(tree, 34 + 12)).toHaveLength(1);
    expect(contentPad(tree)).toBeUndefined();
    expect(edges(tree)).toEqual(["top", "left", "right"]);
  });

  test("lets top-aligned scroll content end above a 3-button navigation bar", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Account">
        <Text>last row</Text>
      </Screen>,
      BUTTON_NAV,
    );
    expect(contentPad(tree)).toBe(48 + 32);
  });

  test("pads a screen that hosts its own list by the bottom inset", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Documents" scroll={false}>
        <Text>list</Text>
      </Screen>,
      BUTTON_NAV,
    );
    expect(paddedViews(tree, 48)).toHaveLength(1);
  });

  test("keeps centred content clear of the bottom inset", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Sign in" verticalAlign="center">
        <Text>form</Text>
      </Screen>,
      HOME_INDICATOR,
    );
    expect(contentPad(tree)).toBe(34 + 16);
    expect(edges(tree)).toEqual(["top", "left", "right"]);
  });

  test("keeps the base padding when the system reports no bottom inset", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
    );
    expect(paddedViews(tree, 12)).toHaveLength(1);
  });
});

describe("Screen keyboard avoidance", () => {
  const spies: Array<{ mockRestore: () => void }> = [];

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  test("pads the outer SafeAreaView by the keyboard inset and drops redundant bottom inset padding", () => {
    spies.push(
      spyOn(Keyboard, "isVisible").mockReturnValue(true),
      spyOn(Keyboard, "metrics").mockReturnValue({
        screenX: 0,
        screenY: 600,
        width: 800,
        height: 320,
      }),
    );

    const tree = render(
      NO_TAB_BAR,
      <Screen title="GoodData s.r.o.">
        <Text>form</Text>
      </Screen>,
      BUTTON_NAV,
    );

    const safeArea = findAll<PaddedProps>(tree, "SafeAreaView")[0];
    expect(safeArea?.props.style?.paddingBottom).toBe(320 + 48);
    expect(contentPad(tree)).toBe(32);

    const withFooter = render(
      NO_TAB_BAR,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
      BUTTON_NAV,
    );
    expect(findAll<PaddedProps>(withFooter, "SafeAreaView")[0]?.props.style?.paddingBottom).toBe(
      320 + 48,
    );
    expect(paddedViews(withFooter, 12)).toHaveLength(1);
    expect(paddedViews(withFooter, 48 + 12)).toHaveLength(0);
  });
});
