import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../i18n/i18n-provider";
import { useAppTheme } from "../theme/theme-context";
import { MarkLoader } from "../ui/brand-loader";
import { Text } from "../ui/text";
import { space } from "../ui/tokens";
import { launchUpdateSurface, SPLASH_LOADER_OFFSET_X, SPLASH_MARK_HEIGHT } from "./launch-update";

/**
 * Full-screen surface replacing the static native splash screen while an
 * over-the-air update is downloading at launch. Adapts background, status bar,
 * and brand mark optical master to the active light or dark scheme.
 */
export function LaunchUpdateScreen() {
  const { t } = useI18n();
  const { effective } = useAppTheme();
  const insets = useSafeAreaInsets();
  const message = t("shell.updating");
  const surface = launchUpdateSurface(effective.scheme);

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(message);
  }, [message]);

  return (
    <View style={[styles.screen, { backgroundColor: surface.backgroundColor }]}>
      <StatusBar style={surface.statusBarStyle} />
      <View style={styles.logoAnchor}>
        <View style={{ transform: [{ translateX: SPLASH_LOADER_OFFSET_X }] }}>
          <MarkLoader height={SPLASH_MARK_HEIGHT} master={surface.master} label={message} />
        </View>
      </View>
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
          style={{ color: surface.textColor }}
        >
          {message}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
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
