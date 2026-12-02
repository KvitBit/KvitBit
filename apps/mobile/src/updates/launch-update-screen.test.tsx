import { describe, expect, test } from "bun:test";
import { brandColors } from "@kvitbit/brand";
import { allText, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { ThemeProvider } from "../theme/theme-provider";
import { launchUpdateSurface } from "./launch-update";
import { LaunchUpdateScreen } from "./launch-update-screen";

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
});
