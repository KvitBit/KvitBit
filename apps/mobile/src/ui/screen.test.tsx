import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import type { ReactElement } from "react";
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

const render = (clearance: number, screen: ReactElement) =>
  hostTree(
    <TestProviders locale="en">
      <TabBarClearance.Provider value={clearance}>{screen}</TabBarClearance.Provider>
    </TestProviders>,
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

  test("adds nothing outside the workspace tabs", () => {
    const tree = render(
      0,
      <Screen title="Sign in" verticalAlign="center">
        <Text>form</Text>
      </Screen>,
    );
    expect(
      findAll<PaddedProps>(tree, "ScrollView")[0]?.props.contentContainerStyle,
    ).toBeUndefined();
    expect(findAll<PaddedProps>(tree, "SafeAreaView")[0]?.props.edges).toContain("bottom");
  });
});
