import CheckCircle2 from "lucide-react-native/icons/circle-check";
import ShieldAlert from "lucide-react-native/icons/shield-exclamation-point";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import type { BotProofState } from "../../platform/altcha/bot-proof";
import { Banner, Icon, LoadingIndicator, Text } from "../../ui";

/** Inline ALTCHA status, shown only when verification is slow, failed, or awaited on submit. */
export function BotProofWidget(props: {
  readonly state: BotProofState;
  readonly onRetry: () => void;
  readonly visible?: boolean;
}) {
  const { t } = useI18n();
  const { state } = props;

  if (state._tag === "NotRequired") return null;
  if (props.visible === false && state._tag !== "Failed") return null;

  if (state._tag === "Failed") {
    return (
      <Banner
        tone="error"
        text={t("auth.botProof.failed")}
        action={{ label: t("common.action.retry"), onPress: props.onRetry }}
      />
    );
  }

  let percent = 0;
  let label = t("auth.botProof.verifying");
  if (state._tag === "Solved") {
    percent = 100;
    label = t("auth.botProof.verified");
  } else if (state._tag === "Solving") {
    percent = Math.min(100, Math.max(0, Math.round(state.progress * 100)));
    label = t("auth.botProof.progress", { percent });
  }

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLiveRegion="polite"
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      className="flex-row items-center gap-3 rounded-control border border-outline-variant bg-surface-container-low p-3"
    >
      {state._tag === "Solved" ? (
        <Icon icon={CheckCircle2} size={18} color="primary" />
      ) : (
        <LoadingIndicator size="small" color="primary" />
      )}
      <View className="flex-1 gap-2">
        <Text variant="bodyMedium">{label}</Text>
        <View
          testID="bot-proof-progress-track"
          className="h-1.5 w-full overflow-hidden rounded-full bg-surface-container-highest"
        >
          <View
            testID="bot-proof-progress-fill"
            className="h-full rounded-full bg-primary"
            style={{ width: `${percent}%` }}
          />
        </View>
      </View>
      {state._tag !== "Solved" && <Icon icon={ShieldAlert} size={16} color="onSurfaceVariant" />}
    </View>
  );
}
