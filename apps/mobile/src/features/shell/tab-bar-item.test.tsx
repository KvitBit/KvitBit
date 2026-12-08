import { describe, expect, test } from "bun:test";
import type { ThemeStyle } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { Menu } from "lucide-react-native";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { appTheme, DEFAULT_PREFERENCE, themeStateOf } from "../../theme/theme-state";
import { TabBarIcon, TabBarLabel } from "./tab-bar-item";
import { activeTabIndicatorTone } from "./tab-bar-model";

const makeTheme = (scheme: "light" | "dark", style: ThemeStyle = "elegant") =>
  appTheme(
    themeStateOf(
      { scheme, highContrast: false, dynamic: null },
      { ...DEFAULT_PREFERENCE, mode: scheme, style, dynamicColor: false },
    ),
  ).native;

describe("activeTabIndicatorTone", () => {
  test("uses secondaryContainer in dark Graphite Atelier where tonal contrast is clear", () => {
    const dark = makeTheme("dark");
    expect(activeTabIndicatorTone(dark)).toEqual({
      surface: "secondaryContainer",
      iconColor: dark.colors.onSecondaryContainer,
    });
  });

  test("falls back to primary in light Graphite Atelier where secondaryContainer matches the bar", () => {
    const light = makeTheme("light");
    expect(activeTabIndicatorTone(light)).toEqual({
      surface: "primary",
      iconColor: light.colors.onPrimary,
    });
  });
});

describe("TabBarIcon", () => {
  test("renders a filled indicator pill when focused and transparent when inactive", () => {
    const dark = makeTheme("dark", "elegant");
    const activeTree = hostTree(<TabBarIcon icon={Menu} focused size={24} theme={dark} />);
    const pill = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; className?: string }>(activeTree, "View"),
        (v) => v.props.testID === "tab-indicator-active",
      ),
    );
    expect(pill?.props.className).toContain("bg-secondary-container");
    expect(pill?.props.className).toContain("rounded-control");

    const inactiveTree = hostTree(
      <TabBarIcon icon={Menu} focused={false} size={24} theme={dark} />,
    );
    const inactivePill = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; className?: string }>(inactiveTree, "View"),
        (v) => v.props.testID === "tab-indicator-inactive",
      ),
    );
    expect(inactivePill?.props.className).toContain("bg-transparent");
  });

  test("uses a full pill radius in cozy style and primary fill in light mode", () => {
    const cozyLight = makeTheme("light", "cozy");
    const tree = hostTree(<TabBarIcon icon={Menu} focused size={24} theme={cozyLight} />);
    const pill = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; className?: string }>(tree, "View"),
        (v) => v.props.testID === "tab-indicator-active",
      ),
    );
    expect(pill?.props.className).toContain("rounded-full");
    expect(pill?.props.className).toContain("bg-primary");
  });
});

describe("TabBarLabel", () => {
  test("renders semibold onSurface label when focused and regular onSurfaceVariant when inactive", () => {
    const dark = makeTheme("dark");
    const activeTree = hostTree(<TabBarLabel label="More" focused theme={dark} />);
    expect(allText(activeTree)).toBe("More");
    const activeNode = findAll<{
      style?: ReadonlyArray<{ fontWeight?: string; color?: string }>;
    }>(activeTree, "Text")[0];
    expect(activeNode?.props.style?.[1]).toMatchObject({
      fontWeight: "600",
      color: dark.colors.onSurface,
    });

    const inactiveTree = hostTree(<TabBarLabel label="More" focused={false} theme={dark} />);
    const inactiveNode = findAll<{
      style?: ReadonlyArray<{ fontWeight?: string; color?: string }>;
    }>(inactiveTree, "Text")[0];
    expect(inactiveNode?.props.style?.[1]).toMatchObject({
      fontWeight: "400",
      color: dark.colors.onSurfaceVariant,
    });
  });
});
