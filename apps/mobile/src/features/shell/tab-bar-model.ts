import { contrastRatio, type NativeTheme, rgbFromHex } from "@kvitbit/ui-port/theme";

const MIN_INDICATOR_CONTRAST = 1.4;

export interface TabIndicatorTone {
  readonly surface: "secondaryContainer" | "primary";
  readonly iconColor: string;
}

/**
 * Picks an active pill role with visible separation from the tab bar surface.
 * Light themes can place `secondaryContainer` close to `surfaceContainer`, so
 * we fall back to `primary` / `onPrimary` when tonal contrast is too low.
 */
export const activeTabIndicatorTone = (theme: NativeTheme): TabIndicatorTone => {
  const ratio = contrastRatio(
    rgbFromHex(theme.colors.secondaryContainer),
    rgbFromHex(theme.colors.surfaceContainer),
  );
  return ratio >= MIN_INDICATOR_CONTRAST
    ? { surface: "secondaryContainer", iconColor: theme.colors.onSecondaryContainer }
    : { surface: "primary", iconColor: theme.colors.onPrimary };
};
