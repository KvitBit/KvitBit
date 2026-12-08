import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import type { ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { findAll, hostTree } from "../testing/element-tree";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";
import { TestProviders } from "../testing/providers";
import { TabBarClearance } from "./tab-bar-clearance";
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

const render = (clearance: number, screen: ReactElement, insets = NO_INSETS) =>
  hostTree(
    <TestProviders locale="en">
      <SafeAreaInsetsContext.Provider value={insets}>
        <TabBarClearance.Provider value={clearance}>{screen}</TabBarClearance.Provider>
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

describe("Screen dock clearance", () => {
  test("pads scroll content by the dock clearance and leaves the bottom inset to it", () => {
    const tree = render(
      110,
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

  test("pads the footer instead of the content when a footer is pinned", () => {
    const tree = render(
      110,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
    );
    expect(
      findAll<PaddedProps>(tree, "ScrollView")[0]?.props.contentContainerStyle,
    ).toBeUndefined();
    const padded = Arr.filter(
      findAll<PaddedProps>(tree, "View"),
      (v) => v.props.style?.paddingBottom === 110,
    );
    expect(padded).toHaveLength(1);
  });

  test("leaves the bottom inset to the dock clearance instead of adding it again", () => {
    const tree = render(
      110,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
      HOME_INDICATOR,
    );
    expect(paddedViews(tree, 110)).toHaveLength(1);
    expect(paddedViews(tree, 144)).toHaveLength(0);
    expect(edges(tree)).toEqual(["top", "left", "right"]);
  });
});

describe("Screen without the dock (wide layout, keyboard up, outside the workspace tabs)", () => {
  test("keeps a top-aligned screen's pinned footer above the home indicator", () => {
    const tree = render(
      0,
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
      0,
      <Screen title="Account">
        <Text>last row</Text>
      </Screen>,
      BUTTON_NAV,
    );
    expect(contentPad(tree)).toBe(48 + 32);
  });

  test("pads a screen that hosts its own list by the bottom inset", () => {
    const tree = render(
      0,
      <Screen title="Documents" scroll={false}>
        <Text>list</Text>
      </Screen>,
      BUTTON_NAV,
    );
    expect(paddedViews(tree, 48)).toHaveLength(1);
  });

  test("keeps centred content clear of the bottom inset", () => {
    const tree = render(
      0,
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
      0,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
    );
    expect(paddedViews(tree, 12)).toHaveLength(1);
  });
});
