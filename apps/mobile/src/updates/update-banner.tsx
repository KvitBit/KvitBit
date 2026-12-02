import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../i18n/i18n-provider";
import { Banner } from "../ui/surface";
import { space } from "../ui/tokens";
import type { ReadyUpdate } from "./ota-update";
import type { UpdatePrompt } from "./update-prompt";
import { useUpdatePrompt } from "./use-update-prompt";

/**
 * The update offer for a newer Android APK or a downloaded over-the-air update,
 * floating over the bottom of every screen above the tab bar without blocking
 * the screen behind it. Mount once in the root layout.
 */
export function UpdateBanner(props: { readonly initialReadyUpdate?: ReadyUpdate | undefined }) {
  const { prompt, accept, dismiss } = useUpdatePrompt(props.initialReadyUpdate);
  return <UpdateBannerView prompt={prompt} onAccept={accept} onDismiss={dismiss} />;
}

/** The banner for `prompt`, or nothing when no update is ready. */
export function UpdateBannerView(props: {
  readonly prompt: UpdatePrompt | undefined;
  readonly onAccept: () => void;
  readonly onDismiss: () => void;
}) {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  if (props.prompt === undefined) return null;
  const text =
    props.prompt.kind === "native-release"
      ? t("shell.updateNativeAvailable", { version: props.prompt.version })
      : t("shell.updateAvailable");
  const actionLabel =
    props.prompt.kind === "native-release" ? t("shell.updateDownload") : t("shell.updateReload");
  return (
    <View
      className="pointer-events-box-none absolute"
      style={{
        bottom: insets.bottom + 88,
        left: insets.left + space.lg,
        right: insets.right + space.lg,
      }}
    >
      <Banner
        tone="info"
        text={text}
        secondaryAction={{ label: t("shell.updateDismiss"), onPress: props.onDismiss }}
        action={{ label: actionLabel, onPress: props.onAccept }}
      />
    </View>
  );
}
