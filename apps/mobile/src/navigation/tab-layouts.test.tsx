import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import type { ReactElement } from "react";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";

mock.module("expo-router", () => expoRouterStandIn());

const [
  { default: SettingsLayout },
  { default: ReportsLayout },
  { findAll, hostTree },
  { TestProviders },
] = await Promise.all([
  import("../../app/w/[ws]/settings/_layout"),
  import("../../app/w/[ws]/reports/_layout"),
  import("../testing/element-tree"),
  import("../testing/providers"),
]);

const declaredTabScreenNames = (element: ReactElement): ReadonlyArray<string> => {
  const tree = hostTree(<TestProviders>{element}</TestProviders>);
  const screens = findAll<{ readonly name: string }>(tree, "TabScreen");
  return Arr.map(screens, (screen) => screen.props.name);
};

describe("nested Tabs layouts", () => {
  test("settings layout declares Tabs.Screen for every sibling route so Expo Router renders it", () => {
    expect(declaredTabScreenNames(<SettingsLayout />)).toEqual(["index", "[section]"]);
  });

  test("reports layout declares Tabs.Screen for every sibling route so Expo Router renders it", () => {
    expect(declaredTabScreenNames(<ReportsLayout />)).toEqual(["[report]"]);
  });
});
