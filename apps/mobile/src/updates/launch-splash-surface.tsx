import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import { useAppTheme } from "../theme/theme-context";
import { MarkLoader } from "../ui/brand-loader";
import { LaunchStatusCaption, SplashMarkAnchor } from "./launch-update-screen";
import { RequiredUpdateBody } from "./required-update-screen";
import { launchUpdateSurface, SPLASH_MARK_HEIGHT } from "./splash-surface";
import type { UpdateActivity } from "./update-activity";

export type LaunchSplashMode = "splash" | "loader" | "settling" | "required";

export interface LaunchSplashSurfaceProps {
  readonly mode: LaunchSplashMode;
  readonly activity?: UpdateActivity | undefined;
  readonly onAccept?: (() => void) | undefined;
  readonly onFallback?: (() => void) | undefined;
  readonly onSettled?: (() => void) | undefined;
}

const loaderStateFor = (mode: LaunchSplashMode, activity: UpdateActivity | undefined) => {
  if (mode === "splash") return { animating: false, settling: false, tone: "default" as const };
  if (mode === "loader") return { animating: true, settling: false, tone: "default" as const };
  if (mode === "settling") return { animating: true, settling: true, tone: "success" as const };
  const kind = activity?.kind ?? "idle";
  return {
    animating: kind === "working" || kind === "downloading",
    settling: false,
    tone: kind === "error" ? ("error" as const) : ("default" as const),
  };
};

/**
 * Single persistent splash/update surface used by the root navigator across
 * `splash`, `loader`, `settling`, and `required` states. Keeping one `MarkLoader`
 * mounted lets transitions between loading, error, retry, and settling animate
 * smoothly in place instead of snapping on remount.
 */
export function LaunchSplashSurface(props: LaunchSplashSurfaceProps) {
  const { t } = useI18n();
  const { effective } = useAppTheme();
  const surface = launchUpdateSurface(effective.scheme);
  const updatingMessage = t("shell.updating");
  const isUpdating = props.mode === "loader" || props.mode === "settling";
  const loader = loaderStateFor(props.mode, props.activity);

  useEffect(() => {
    if (props.mode === "loader") {
      AccessibilityInfo.announceForAccessibility(updatingMessage);
    }
  }, [props.mode, updatingMessage]);

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: surface.backgroundColor }]}>
      <StatusBar style={surface.statusBarStyle} />
      <SplashMarkAnchor hidden={props.mode === "required" || props.mode === "splash"}>
        <MarkLoader
          height={SPLASH_MARK_HEIGHT}
          master={surface.master}
          label={isUpdating ? updatingMessage : undefined}
          animating={loader.animating}
          settling={loader.settling}
          tone={loader.tone}
          onSettled={props.mode === "settling" ? props.onSettled : undefined}
        />
      </SplashMarkAnchor>
      {isUpdating && <LaunchStatusCaption message={updatingMessage} color={surface.textColor} />}
      {props.mode === "required" && props.onAccept !== undefined && (
        <RequiredUpdateBody
          activity={props.activity}
          onAccept={props.onAccept}
          onFallback={props.onFallback}
          textColor={surface.textColor}
        />
      )}
    </View>
  );
}
