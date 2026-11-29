import { describe, expect, test } from "bun:test";
import { KvitbitDefaultTheme } from "@kvitbit/ui-port/theme";
import * as Option from "effect/Option";
import type { Theme as NavigationTheme } from "expo-router";
import {
  appTheme,
  DEFAULT_PREFERENCE,
  deviceDynamicRoles,
  navigationTheme,
  themeStateOf,
} from "./theme-state";

const device = { scheme: "light", highContrast: false, dynamic: null } as const;

describe("theme state", () => {
  test("no dynamic palette falls back to the Kvitbit default", () => {
    const theme = appTheme(themeStateOf(device, DEFAULT_PREFERENCE));
    expect(theme.effective.origin).toBe("default");
    expect(theme.native.colors.primary).toBe(KvitbitDefaultTheme.schemes.light.roles.primary);
    expect(theme.native.dark).toBe(false);
  });

  test("a device dynamic palette wins while the preference allows it", () => {
    const dynamic = { _tag: "Seed", seed: "#6750A4" } as const;
    const on = appTheme(themeStateOf({ ...device, dynamic }, DEFAULT_PREFERENCE));
    expect(on.effective.origin).toBe("dynamic");
    const off = appTheme(
      themeStateOf({ ...device, dynamic }, { ...DEFAULT_PREFERENCE, dynamicColor: false }),
    );
    expect(off.effective.origin).toBe("default");
  });

  test("a malformed platform report counts as no dynamic colour", () => {
    const roles = deviceDynamicRoles({ _tag: "Seed", seed: "nope" });
    expect(Option.isNone(roles)).toBe(true);
  });

  test("system dark scheme and OS high contrast reach the effective theme", () => {
    const theme = appTheme(
      themeStateOf({ scheme: "dark", highContrast: true, dynamic: null }, DEFAULT_PREFERENCE),
    );
    expect(theme.native.dark).toBe(true);
    expect(theme.effective.contrast).toBe("medium");
  });

  test("navigationTheme maps light and dark surface roles onto Expo Router theme while keeping fonts", () => {
    const base: NavigationTheme = {
      dark: false,
      colors: {
        primary: "rgb(0, 122, 255)",
        background: "rgb(242, 242, 242)",
        card: "rgb(255, 255, 255)",
        text: "rgb(28, 28, 30)",
        border: "rgb(216, 216, 216)",
        notification: "rgb(255, 59, 48)",
      },
      fonts: {
        regular: { fontFamily: "system-ui", fontWeight: "400" },
        medium: { fontFamily: "system-ui", fontWeight: "500" },
        bold: { fontFamily: "system-ui", fontWeight: "600" },
        heavy: { fontFamily: "system-ui", fontWeight: "700" },
      },
    };
    const dark = appTheme(
      themeStateOf({ scheme: "dark", highContrast: false, dynamic: null }, DEFAULT_PREFERENCE),
    );
    const navDark = navigationTheme({ native: dark.native, base });
    expect(navDark.dark).toBe(true);
    expect(navDark.colors).toEqual({
      primary: dark.native.colors.primary,
      background: dark.native.colors.surface,
      card: dark.native.colors.surfaceContainer,
      text: dark.native.colors.onSurface,
      border: dark.native.colors.outlineVariant,
      notification: dark.native.colors.error,
    });
    expect(navDark.fonts).toBe(base.fonts);

    const light = appTheme(themeStateOf(device, DEFAULT_PREFERENCE));
    const navLight = navigationTheme({ native: light.native, base });
    expect(navLight.dark).toBe(false);
    expect(navLight.colors.background).toBe(light.native.colors.surface);
  });
});
