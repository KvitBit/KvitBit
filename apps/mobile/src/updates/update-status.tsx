import { View } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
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

export function IndeterminateProgress({ label }: { readonly label: string }) {
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      className="h-2 w-full overflow-hidden rounded-full bg-inverse-on-surface/20"
    >
      <View className="h-full w-2/5 rounded-full bg-inverse-on-surface opacity-85" />
    </View>
  );
}
