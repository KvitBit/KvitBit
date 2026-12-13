import { brandColors, type MarkMaster } from "@kvitbit/brand";
import type { ReloadScreenOptions } from "expo-updates";
import { Appearance, Platform } from "react-native";
import { SPLASH_LOGO_DATA_URI } from "./splash-logo-data";

/**
 * Matches `expo-splash-screen`'s `imageWidth: 160` in `app.json`, keeping the
 * 256×256 canonical mark's ink (120dp tall, 84dp corner radius) inside Android
 * 12+'s 192dp circular splash mask without clipping.
 */
export const SPLASH_MARK_HEIGHT = 160;

/**
 * Surface palette for the full-screen launch update screen, matching the native
 * splash screen's light (`#F4F4F5`) and dark (`#111111`) backgrounds and picking
 * the matching optical master and ink color.
 */
export const launchUpdateSurface = (
  scheme: MarkMaster,
): {
  readonly master: MarkMaster;
  readonly backgroundColor: string;
  readonly textColor: string;
  readonly statusBarStyle: "light" | "dark";
} =>
  scheme === "dark"
    ? {
        master: "dark",
        backgroundColor: brandColors.iconTile,
        textColor: brandColors.inkOnDark,
        statusBarStyle: "light",
      }
    : {
        master: "light",
        backgroundColor: brandColors.splashBackground,
        textColor: brandColors.inkOnLight,
        statusBarStyle: "dark",
      };

/**
 * The `Updates.reloadAsync` reload screen drawn as the native splash, so it
 * matches the reloaded app's first frame, the reveal held on its splash frame.
 * Without options expo-updates shows a white screen with a blue spinner.
 */
export const splashReloadScreen = ({
  scheme,
  platform,
}: {
  readonly scheme: MarkMaster;
  readonly platform: string;
}): ReloadScreenOptions => ({
  backgroundColor: launchUpdateSurface(scheme).backgroundColor,
  image: {
    url: SPLASH_LOGO_DATA_URI[scheme],
    width: SPLASH_MARK_HEIGHT,
    height: SPLASH_MARK_HEIGHT,
    scale: 1,
  },
  spinner: { enabled: false },
  // Android drops the screen when the bundle finishes running, before React's
  // first frame, so a fade covers the gap. iOS waits for content to appear.
  fade: platform === "android",
});

/**
 * The reload screen for the system scheme, which the native splash and the
 * reloaded app's first frame (default theme preference) both follow.
 */
export const currentSplashReloadScreen = (): ReloadScreenOptions =>
  splashReloadScreen({
    scheme: Appearance.getColorScheme() === "dark" ? "dark" : "light",
    platform: Platform.OS,
  });
