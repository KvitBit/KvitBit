import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../i18n/i18n-provider";
import { Banner } from "../ui/surface";
import { space } from "../ui/tokens";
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
  const insets = useSafeAreaInsets();
  if (props.prompt === undefined) return null;

  const kind = props.activity?.kind ?? "idle";
  const { message, action } = updateStatus[kind];
  const offer =
    props.prompt.kind === "native-release"
      ? t("shell.updateNativeAvailable", { version: props.prompt.version })
      : t("shell.updateAvailable");
  const secondaryAction =
    kind === "idle"
      ? { label: t("shell.updateDismiss"), onPress: props.onDismiss }
      : action !== undefined && props.onFallback !== undefined
        ? { label: local(updateCopy.fallback), onPress: props.onFallback }
        : undefined;

  return (
    <View
      className="pointer-events-box-none absolute gap-2"
      style={{
        bottom: insets.bottom + 88,
        left: insets.left + space.lg,
        right: insets.right + space.lg,
      }}
    >
      <Banner
        tone={kind === "error" ? "error" : "info"}
        text={message === undefined ? offer : local(message)}
        {...(secondaryAction === undefined ? {} : { secondaryAction })}
        {...(action === undefined
          ? {}
          : { action: { label: local(action), onPress: props.onAccept } })}
      />
      {props.activity?.kind === "downloading" ? (
        <UpdateProgress fraction={props.activity.fraction} />
      ) : null}
    </View>
  );
}
