import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../i18n/i18n-provider";
import { useAppTheme } from "../theme/theme-context";
import { MarkLoader } from "../ui/brand-loader";
import { Text } from "../ui/text";
import { space } from "../ui/tokens";
import { SPLASH_LOADER_OFFSET_X } from "./launch-update";
import { launchUpdateSurface, SPLASH_MARK_HEIGHT } from "./splash-surface";

export interface LaunchUpdateScreenProps {
  /** Finish the loader's last punch on the canonical mark, then call `onSettled`. */
  readonly settling?: boolean | undefined;
  readonly onSettled?: (() => void) | undefined;
}

/**
 * Full-screen surface replacing the static native splash screen while an
 * over-the-air update is downloading at launch. Adapts background, status bar,
 * and brand mark optical master to the active light or dark scheme. Absolutely
 * filled, so it can settle on top of the app once the app is ready.
 */
export function LaunchUpdateScreen(props: LaunchUpdateScreenProps) {
  const { t } = useI18n();
  const { effective } = useAppTheme();
  const message = t("shell.updating");
  const surface = launchUpdateSurface(effective.scheme);

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(message);
  }, [message]);

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: surface.backgroundColor }]}>
      <StatusBar style={surface.statusBarStyle} />
      <SplashMarkAnchor>
        <MarkLoader
          height={SPLASH_MARK_HEIGHT}
          master={surface.master}
          label={message}
          tone={props.settling === true ? "success" : "default"}
          settling={props.settling}
          onSettled={props.onSettled}
        />
      </SplashMarkAnchor>
      <LaunchStatusCaption message={message} color={surface.textColor} />
    </View>
  );
}

/**
 * Pins a `SPLASH_MARK_HEIGHT` loader to the native splash mark's exact position:
 * centered in the full window and shifted by `SPLASH_LOADER_OFFSET_X`. Every
 * screen that replaces the splash shows its mark through this anchor.
 */
export function SplashMarkAnchor(props: {
  readonly children: ReactNode;
  readonly hidden?: boolean | undefined;
}) {
  const hidden = props.hidden === true;
  return (
    <View
      style={styles.logoAnchor}
      pointerEvents="none"
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      accessibilityElementsHidden={hidden}
    >
      <View style={{ transform: [{ translateX: SPLASH_LOADER_OFFSET_X }] }}>{props.children}</View>
    </View>
  );
}

/** The "Updating…" line under the splash mark, shared with the reveal overlay so it never moves. */
export function LaunchStatusCaption(props: { readonly message: string; readonly color: string }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.statusAnchor,
        {
          paddingTop: SPLASH_MARK_HEIGHT / 2 + space.xl,
          paddingBottom: insets.bottom + space.lg,
          paddingLeft: insets.left + space.xl,
          paddingRight: insets.right + space.xl,
        },
      ]}
    >
      <Text
        variant="titleMedium"
        align="center"
        accessibilityLiveRegion="polite"
        style={{ color: props.color }}
      >
        {props.message}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  logoAnchor: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  statusAnchor: {
    alignItems: "center",
    left: 0,
    position: "absolute",
    right: 0,
    top: "50%",
  },
});
