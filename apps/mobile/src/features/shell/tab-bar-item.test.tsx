import { describe, expect, test } from "bun:test";
import type { ThemeStyle } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import Menu from "lucide-react-native/icons/menu";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { ThemeContext } from "../../theme/theme-context";
import { appTheme, DEFAULT_PREFERENCE, themeStateOf } from "../../theme/theme-state";
import { TabBarIcon, TabBarIndicator, TabBarLabel } from "./tab-bar-item";

const makeAppTheme = (scheme: "light" | "dark", style: ThemeStyle = "elegant") =>
  appTheme(
    themeStateOf(
      { scheme, highContrast: false, dynamic: null },
      { ...DEFAULT_PREFERENCE, mode: scheme, style, dynamicColor: false },
    ),
  );

const makeTheme = (scheme: "light" | "dark", style: ThemeStyle = "elegant") =>
  makeAppTheme(scheme, style).native;

describe("TabBarIcon", () => {
  test("renders no pill background, full opacity with primary bold icon when focused, and muted icon when inactive", () => {
    const dark = makeTheme("dark", "elegant");
    const activeTree = hostTree(<TabBarIcon icon={Menu} focused size={24} theme={dark} />);
    const activeContainer = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; className?: string; style?: { opacity?: number } }>(
          activeTree,
          "View",
        ),
        (v) => v.props.testID === "tab-indicator-active",
      ),
    );
    expect(activeContainer?.props.className).toContain("h-6");
    expect(activeContainer?.props.className).toContain("bg-transparent");
    expect(activeContainer?.props.className).not.toContain("bg-secondary-container");
    expect(activeContainer?.props.className).not.toContain("bg-primary");
    expect(activeContainer?.props.style).toEqual({ opacity: 1 });

    const activeSvg = findAll<{ stroke?: string; color?: string; strokeWidth?: number }>(
      activeTree,
      "Svg",
    )[0];
    expect(activeSvg?.props.color ?? activeSvg?.props.stroke).toBe(dark.colors.primary);
    expect(activeSvg?.props.strokeWidth).toBe(2.25);

    const inactiveTree = hostTree(
      <TabBarIcon icon={Menu} focused={false} size={24} theme={dark} />,
    );
    const inactiveContainer = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; className?: string; style?: { opacity?: number } }>(
          inactiveTree,
          "View",
        ),
        (v) => v.props.testID === "tab-indicator-inactive",
      ),
    );
    expect(inactiveContainer?.props.className).toContain("bg-transparent");
    expect(inactiveContainer?.props.style).toEqual({ opacity: 0.6 });

    const inactiveSvg = findAll<{ stroke?: string; color?: string; strokeWidth?: number }>(
      inactiveTree,
      "Svg",
    )[0];
    expect(inactiveSvg?.props.color ?? inactiveSvg?.props.stroke).toBe(
      dark.colors.onSurfaceVariant,
    );
    expect(inactiveSvg?.props.strokeWidth).toBe(1.75);
  });
});

describe("TabBarLabel", () => {
  test("renders semibold full-opacity onSurface label when focused and muted regular onSurfaceVariant when inactive", () => {
    const darkApp = makeAppTheme("dark");
    const dark = darkApp.native;
    const providerValue = {
      ...darkApp,
      preference: { ...DEFAULT_PREFERENCE, mode: "dark" as const },
      setPreference: () => undefined,
      dynamicAvailable: false,
    };
    interface LabelStyle {
      readonly fontSize?: number;
      readonly fontWeight?: string;
      readonly color?: string;
      readonly opacity?: number;
    }
    const flatten = (style: ReadonlyArray<LabelStyle | null | undefined> | undefined): LabelStyle =>
      Arr.reduce(style ?? [], {} satisfies LabelStyle, (acc, item) =>
        item === null || item === undefined ? acc : { ...acc, ...item },
      );

    const activeTree = hostTree(
      <ThemeContext.Provider value={providerValue}>
        <TabBarLabel label="More" focused />
      </ThemeContext.Provider>,
    );
    expect(allText(activeTree)).toBe("More");
    const activeNode = findAll<{
      className?: string;
      style?: ReadonlyArray<LabelStyle | null | undefined>;
    }>(activeTree, "Text")[0];
    expect(activeNode?.props.className).toBeUndefined();
    expect(flatten(activeNode?.props.style)).toMatchObject({
      fontSize: 12,
      fontWeight: "600",
      color: dark.colors.onSurface,
      opacity: 1,
    });

    const inactiveTree = hostTree(
      <ThemeContext.Provider value={providerValue}>
        <TabBarLabel label="More" focused={false} />
      </ThemeContext.Provider>,
    );
    const inactiveNode = findAll<{
      style?: ReadonlyArray<LabelStyle | null | undefined>;
    }>(inactiveTree, "Text")[0];
    expect(flatten(inactiveNode?.props.style)).toMatchObject({
      fontWeight: "400",
      color: dark.colors.onSurfaceVariant,
      opacity: 0.6,
    });
  });
});

describe("TabBarIndicator", () => {
  test("renders a 4x4 square primary bit in elegant style when focused and transparent placeholder when inactive", () => {
    const dark = makeTheme("dark", "elegant");
    const activeTree = hostTree(<TabBarIndicator focused theme={dark} />);
    const activeBit = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; className?: string }>(activeTree, "View"),
        (v) => v.props.testID === "tab-bit-active",
      ),
    );
    expect(activeBit?.props.className).toContain("size-1");
    expect(activeBit?.props.className).toContain("rounded-none");
    expect(activeBit?.props.className).toContain("bg-primary");

    const inactiveTree = hostTree(<TabBarIndicator focused={false} theme={dark} />);
    const inactiveBit = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; className?: string }>(inactiveTree, "View"),
        (v) => v.props.testID === "tab-bit-inactive",
      ),
    );
    expect(inactiveBit?.props.className).toContain("size-1");
    expect(inactiveBit?.props.className).toContain("bg-transparent");
  });

  test("renders a rounded dot in cozy style", () => {
    const cozyLight = makeTheme("light", "cozy");
    const tree = hostTree(<TabBarIndicator focused theme={cozyLight} />);
    const bit = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; className?: string }>(tree, "View"),
        (v) => v.props.testID === "tab-bit-active",
      ),
    );
    expect(bit?.props.className).toContain("rounded-full");
    expect(bit?.props.className).toContain("bg-primary");
  });
});
