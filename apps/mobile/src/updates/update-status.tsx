import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, type LayoutChangeEvent, View } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import {
  MOTION_DURATION_MS,
  motionEasing,
  nativeMotionDriver,
  useReducedMotion,
} from "../ui/motion";
import { cn } from "../ui/styles";
import { clampProgressPercent, type UpdateActivity } from "./update-activity";
import { updateCopy } from "./update-copy";

export interface UpdateActionProps {
  readonly activity?: UpdateActivity | undefined;
  readonly onAccept: () => void;
  readonly onFallback?: (() => void) | undefined;
}

export function UpdateProgress({
  fraction,
  tone = "default",
}: {
  readonly fraction: number;
  readonly tone?: "default" | "inverted";
}) {
  const { local } = useI18n();
  const percent = clampProgressPercent(fraction);
  const trackClass = tone === "inverted" ? "bg-inverse-on-surface/20" : "bg-surface-variant";
  const fillClass = tone === "inverted" ? "bg-inverse-on-surface" : "bg-primary";
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={local(updateCopy.downloading)}
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      className={cn("h-2 w-full overflow-hidden rounded-full", trackClass)}
    >
      <View className={cn("h-full rounded-full", fillClass)} style={{ width: `${percent}%` }} />
    </View>
  );
}

const INDETERMINATE_BAR_RATIO = 0.4;
const DEFAULT_TRACK_WIDTH = 280;

export function IndeterminateProgress({ label }: { readonly label: string }) {
  const reducedMotion = useReducedMotion();
  const [trackWidth, setTrackWidth] = useState(DEFAULT_TRACK_WIDTH);
  const progress = useRef(new Animated.Value(0)).current;

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next > 0) setTrackWidth((current) => (current === next ? current : next));
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      progress.setValue(0);
      return;
    }
    progress.setValue(0);
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: MOTION_DURATION_MS.indeterminate,
        easing: motionEasing.standard,
        useNativeDriver: nativeMotionDriver(),
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [reducedMotion, progress]);

  const barWidth = Math.round(trackWidth * INDETERMINATE_BAR_RATIO);
  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [-barWidth, trackWidth],
  });

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      onLayout={handleLayout}
      className="h-2 w-full overflow-hidden rounded-full bg-inverse-on-surface/20"
    >
      {reducedMotion ? (
        <View className="h-full w-2/5 rounded-full bg-inverse-on-surface opacity-85" />
      ) : (
        <Animated.View
          className="h-full rounded-full bg-inverse-on-surface opacity-85"
          style={{ width: barWidth, transform: [{ translateX }] }}
        />
      )}
    </View>
  );
}
