import { View } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import { Button } from "../ui/button";
import { useBottomOverlayPlacement } from "../ui/overlay-context";
import { Banner } from "../ui/surface";
import { updateCopy, updateStatus } from "./update-copy";
import type { UpdatePrompt } from "./update-prompt";
import { type UpdateActionProps, UpdateProgress } from "./update-status";

export function UpdateBannerView(
  props: UpdateActionProps & {
    readonly prompt: UpdatePrompt | undefined;
    readonly onDismiss: () => void;
  },
) {
  const { local, t } = useI18n();
  const placement = useBottomOverlayPlacement();
  if (props.prompt === undefined) return null;

  const kind = props.activity?.kind ?? "idle";
  const { message, action } = updateStatus[kind];
  const secondaryAction =
    kind === "idle" || kind === "error"
      ? { label: t("shell.updateDismiss"), onPress: props.onDismiss }
      : undefined;

  return (
    <View className="pointer-events-box-none absolute gap-2" style={placement}>
      <Banner
        tone={kind === "error" ? "error" : "info"}
        text={message === undefined ? t("shell.updateAvailable") : local(message)}
        {...(secondaryAction === undefined ? {} : { secondaryAction })}
        {...(action === undefined
          ? {}
          : { action: { label: local(action), onPress: props.onAccept } })}
      />
      {kind === "error" && props.onFallback !== undefined && (
        <View className="self-end">
          <Button kind="tonal" label={local(updateCopy.fallback)} onPress={props.onFallback} />
        </View>
      )}
      {props.activity?.kind === "downloading" && (
        <UpdateProgress fraction={props.activity.fraction} />
      )}
    </View>
  );
}
