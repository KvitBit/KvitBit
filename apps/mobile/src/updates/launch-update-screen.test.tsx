import { describe, expect, test } from "bun:test";
import { brandColors, LOADER_GRID_HEIGHT, LOADER_GRID_WIDTH, MARK_GRID_SIZE } from "@kvitbit/brand";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import appConfig from "../../app.json" with { type: "json" };
import { allText, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { ThemeProvider } from "../theme/theme-provider";
import { SPLASH_LOADER_OFFSET_X } from "./launch-update";
import { LaunchUpdateScreen } from "./launch-update-screen";
import { launchUpdateSurface, SPLASH_MARK_HEIGHT } from "./splash-surface";

describe("launchUpdateSurface", () => {
  test("selects dark master and light ink on dark background", () => {
    expect(launchUpdateSurface("dark")).toEqual({
      master: "dark",
      backgroundColor: brandColors.iconTile,
      textColor: brandColors.inkOnDark,
      statusBarStyle: "light",
    });
  });

  test("selects light master and dark ink on light background", () => {
    expect(launchUpdateSurface("light")).toEqual({
      master: "light",
      backgroundColor: brandColors.splashBackground,
      textColor: brandColors.inkOnLight,
      statusBarStyle: "dark",
    });
  });
});

describe("LaunchUpdateScreen", () => {
  test("renders updating status message in light and dark schemes", () => {
    for (const mode of ["light", "dark"] as const) {
      const tree = hostTree(<LaunchUpdateScreen />, (node) => (
        <TestProviders>
          <ThemeProvider
            initialPreference={{
              mode,
              style: "elegant",
              contrast: "standard",
              dynamicColor: false,
            }}
          >
            {node}
          </ThemeProvider>
        </TestProviders>
      ));
      expect(tree).not.toBeNull();
      expect(allText(tree)).toContain("Updating…");
    }
  });

  test("matches expo-splash-screen imageWidth, fits Android 12+ circular mask, and centers the K mark", () => {
    const SplashPlugin = Schema.Tuple([
      Schema.Literal("expo-splash-screen"),
      Schema.Struct({ imageWidth: Schema.Finite }),
    ]);
    const splashPlugin = Option.getOrUndefined(
      Arr.findFirst(appConfig.expo.plugins, (entry) =>
        Schema.decodeUnknownOption(SplashPlugin)(entry),
      ),
    );
    expect(splashPlugin?.[1].imageWidth).toBe(SPLASH_MARK_HEIGHT);
    // Mark ink spans (34..222, 32..224) on a 256×256 grid; corner radius must stay inside Android 12+'s 96dp mask radius.
    const cornerRadiusDp = (SPLASH_MARK_HEIGHT * Math.hypot(94, 96)) / MARK_GRID_SIZE;
    expect(cornerRadiusDp).toBeLessThan(96);

    const expectedOffsetX =
      ((LOADER_GRID_WIDTH - MARK_GRID_SIZE) / 2) * (SPLASH_MARK_HEIGHT / LOADER_GRID_HEIGHT);
    expect(SPLASH_LOADER_OFFSET_X).toBe(expectedOffsetX);

    const tree = hostTree(<LaunchUpdateScreen />, (node) => <TestProviders>{node}</TestProviders>);
    const translated = Arr.some(
      findAll<{ style?: { transform?: ReadonlyArray<{ translateX?: number }> } }>(tree, "View"),
      (node) =>
        Arr.some(
          node.props.style?.transform ?? [],
          (entry) => entry.translateX === expectedOffsetX,
        ),
    );
    expect(translated).toBe(true);
  });
});
