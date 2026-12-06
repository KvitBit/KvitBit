import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { BackHandler, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../i18n/i18n-provider";
import { useAppTheme } from "../theme/theme-context";
import { MarkLoader } from "../ui/brand-loader";
import { Button } from "../ui/button";
import { Text } from "../ui/text";
import { space } from "../ui/tokens";
import { launchUpdateSurface } from "./launch-update";
import { updateCopy, updateStatus } from "./update-copy";
import { type UpdateActionProps, UpdateProgress } from "./update-status";

export function RequiredUpdateScreen({ activity, onAccept, onFallback }: UpdateActionProps) {
  const { local } = useI18n();
  const { effective } = useAppTheme();
  const insets = useSafeAreaInsets();
  const surface = launchUpdateSurface(effective.scheme);
  const kind = activity?.kind ?? "idle";
  const { message, action } = updateStatus[kind];

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => subscription.remove();
  }, []);

  return (
    <ScrollView
      style={{ backgroundColor: surface.backgroundColor }}
      contentContainerStyle={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingTop: insets.top + space.xl,
        paddingBottom: insets.bottom + space.xl,
        paddingLeft: insets.left + space.xl,
        paddingRight: insets.right + space.xl,
        gap: space.xl,
      }}
    >
      <StatusBar style={surface.statusBarStyle} />
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <MarkLoader height={120} master={surface.master} />
      </View>
      <Text variant="titleMedium" align="center" style={{ color: surface.textColor }}>
        {local(updateCopy.required)}
      </Text>
      {message === undefined ? null : (
        <Text
          variant="bodyMedium"
          align="center"
          accessibilityLiveRegion="polite"
          style={{ color: surface.textColor }}
        >
          {local(message)}
        </Text>
      )}
      {activity?.kind === "downloading" ? <UpdateProgress fraction={activity.fraction} /> : null}
      {action === undefined ? null : <Button label={local(action)} onPress={onAccept} />}
      {action === undefined || onFallback === undefined ? null : (
        <Button kind="text" label={local(updateCopy.fallback)} onPress={onFallback} />
      )}
    </ScrollView>
  );
}
