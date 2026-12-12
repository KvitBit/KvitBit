import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { BackHandler, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../i18n/i18n-provider";
import { useAppTheme } from "../theme/theme-context";
import { MarkLoader } from "../ui/brand-loader";
import { Button } from "../ui/button";
import { Text } from "../ui/text";
import { space } from "../ui/tokens";
import { SplashMarkAnchor } from "./launch-update-screen";
import { launchUpdateSurface, SPLASH_MARK_HEIGHT } from "./splash-surface";
import { updateCopy, updateStatus } from "./update-copy";
import { type UpdateActionProps, UpdateProgress } from "./update-status";

/**
 * Copy, progress bar, and actions below the splash mark for a required update,
 * plus the Android hardware-back guard. Shared with `LaunchSplashSurface` so
 * transitioning between updating and required keeps one `MarkLoader` mounted.
 */
export function RequiredUpdateBody({
  activity,
  onAccept,
  onFallback,
  textColor,
}: UpdateActionProps & { readonly textColor: string }) {
  const { local } = useI18n();
  const insets = useSafeAreaInsets();
  const kind = activity?.kind ?? "idle";
  const { message, action } = updateStatus[kind];

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => subscription.remove();
  }, []);

  return (
    <ScrollView
      style={styles.belowMark}
      contentContainerClassName="items-center gap-6"
      contentContainerStyle={{
        paddingTop: space.xl,
        paddingBottom: insets.bottom + space.xl,
        paddingLeft: insets.left + space.xl,
        paddingRight: insets.right + space.xl,
      }}
    >
      <Text variant="titleMedium" align="center" style={{ color: textColor }}>
        {local(updateCopy.required)}
      </Text>
      {message !== undefined && (
        <Text
          variant="bodyMedium"
          align="center"
          accessibilityLiveRegion="polite"
          style={{ color: textColor }}
        >
          {local(message)}
        </Text>
      )}
      {activity?.kind === "downloading" && <UpdateProgress fraction={activity.fraction} />}
      {action !== undefined && <Button label={local(action)} onPress={onAccept} />}
      {action !== undefined && onFallback !== undefined && (
        <Button kind="text" label={local(updateCopy.fallback)} onPress={onFallback} />
      )}
    </ScrollView>
  );
}

/**
 * Replaces the native splash when the server requires an update. The mark stays
 * at the splash position in every state; copy and actions scroll in the area
 * below it, so a longer message or an extra button never moves or covers it.
 */
export function RequiredUpdateScreen({ activity, onAccept, onFallback }: UpdateActionProps) {
  const { effective } = useAppTheme();
  const surface = launchUpdateSurface(effective.scheme);
  const kind = activity?.kind ?? "idle";
  const animating = kind === "working" || kind === "downloading";
  const tone = kind === "error" ? "error" : "default";

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: surface.backgroundColor }]}>
      <StatusBar style={surface.statusBarStyle} />
      <SplashMarkAnchor hidden>
        <MarkLoader
          height={SPLASH_MARK_HEIGHT}
          master={surface.master}
          animating={animating}
          tone={tone}
        />
      </SplashMarkAnchor>
      <RequiredUpdateBody
        activity={activity}
        onAccept={onAccept}
        onFallback={onFallback}
        textColor={surface.textColor}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // The splash mark is centered in the window, so its bottom edge is half its height below center.
  belowMark: {
    bottom: 0,
    left: 0,
    marginTop: SPLASH_MARK_HEIGHT / 2,
    position: "absolute",
    right: 0,
    top: "50%",
  },
});
