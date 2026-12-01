import { CheckCircle2, ShieldAlert } from "lucide-react-native";
import { ActivityIndicator, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import type { BotProofState } from "../../platform/altcha/bot-proof";
import { useTheme } from "../../theme/theme-provider";
import { Banner, Icon, Text } from "../../ui";

/** Inline ALTCHA status, shown only when verification is slow, failed, or awaited on submit. */
export function BotProofWidget(props: {
  readonly state: BotProofState;
  readonly onRetry: () => void;
  readonly visible?: boolean;
}) {
  const { t } = useI18n();
  const theme = useTheme();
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

  const percent =
    state._tag === "Solved"
      ? 100
      : state._tag === "Solving"
        ? Math.min(100, Math.max(0, Math.round(state.progress * 100)))
        : 0;

  const label =
    state._tag === "Fetching"
      ? t("auth.botProof.verifying")
      : state._tag === "Solving"
        ? t("auth.botProof.progress", { percent })
        : t("auth.botProof.verified");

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
        <ActivityIndicator size="small" color={theme.colors.primary} />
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
      {state._tag === "Solved" ? null : (
        <Icon icon={ShieldAlert} size={16} color="onSurfaceVariant" />
      )}
    </View>
  );
}
