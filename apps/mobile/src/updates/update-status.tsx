import { View } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import type { UpdateActivity } from "./update-activity";
import { updateCopy } from "./update-copy";

export interface UpdateActionProps {
  readonly activity?: UpdateActivity | undefined;
  readonly onAccept: () => void;
  readonly onFallback?: (() => void) | undefined;
}

export function UpdateProgress({ fraction }: { readonly fraction: number }) {
  const { local } = useI18n();
  const percent = Number.isFinite(fraction)
    ? Math.round(Math.min(1, Math.max(0, fraction)) * 100)
    : 0;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={local(updateCopy.downloading)}
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      className="h-2 w-full overflow-hidden rounded-full bg-surface-variant"
    >
      <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
    </View>
  );
}
