import type { M3ColorRole } from "@kvitbit/api-contract";
import AlertCircle from "lucide-react-native/icons/circle-exclamation-point";
import Download from "lucide-react-native/icons/download";
import ExternalLink from "lucide-react-native/icons/external-link";
import ShieldAlert from "lucide-react-native/icons/shield-exclamation-point";
import X from "lucide-react-native/icons/x";
import { Pressable, View } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import { Icon, type IconComponent } from "../ui/icon";
import { LoadingIndicator } from "../ui/loading-indicator";
import { useBottomOverlayPlacement } from "../ui/overlay-context";
import { cn } from "../ui/styles";
import { Text } from "../ui/text-view";
import { space } from "../ui/tokens";
import { clampProgressPercent, type UpdateActivity } from "./update-activity";
import { updateCopy, updateStatus } from "./update-copy";
import type { UpdatePrompt } from "./update-prompt";
import { IndeterminateProgress, type UpdateActionProps, UpdateProgress } from "./update-status";

type DrawerTone = "info" | "error";
type ActivityKind = UpdateActivity["kind"];

const BADGE_ICON: Readonly<Record<Exclude<ActivityKind, "working">, IconComponent>> = {
  idle: Download,
  downloading: Download,
  permission: ShieldAlert,
  error: AlertCircle,
};

function StatusBadge({ kind, tone }: { readonly kind: ActivityKind; readonly tone: DrawerTone }) {
  const isError = tone === "error";
  const badgeClass = isError
    ? "border-on-error/20 bg-on-error/15"
    : "border-inverse-on-surface/15 bg-inverse-on-surface/10";
  const iconColor: M3ColorRole = isError ? "onError" : "inverseOnSurface";

  return (
    <View
      accessible={false}
      className={cn("size-8 shrink-0 items-center justify-center rounded-badge border", badgeClass)}
    >
      {kind === "working" ? (
        <LoadingIndicator size="small" color="inverseOnSurface" />
      ) : (
        <Icon icon={BADGE_ICON[kind]} size={16} color={iconColor} />
      )}
    </View>
  );
}

const DRAWER_BUTTON_BOX: Readonly<
  Record<DrawerTone, Readonly<Record<"primary" | "text" | "tonal", string>>>
> = {
  info: {
    primary: "flex-1 bg-inverse-on-surface",
    tonal: "w-full border border-on-error/30 bg-on-error/15",
    text: "bg-transparent",
  },
  error: {
    primary: "flex-1 bg-on-error",
    tonal: "w-full border border-on-error/30 bg-on-error/15",
    text: "bg-transparent",
  },
};

const DRAWER_BUTTON_TEXT: Readonly<
  Record<DrawerTone, Readonly<Record<"primary" | "text" | "tonal", M3ColorRole>>>
> = {
  info: {
    primary: "inverseSurface",
    tonal: "inverseOnSurface",
    text: "inverseOnSurface",
  },
  error: {
    primary: "error",
    tonal: "onError",
    text: "onError",
  },
};

function DrawerButton({
  label,
  onPress,
  tone,
  variant,
  external = false,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly tone: DrawerTone;
  readonly variant: "primary" | "text" | "tonal";
  readonly external?: boolean;
}) {
  const boxClass = DRAWER_BUTTON_BOX[tone][variant];
  const textColor = DRAWER_BUTTON_TEXT[tone][variant];

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className={cn(
        "min-h-11 shrink-0 flex-row items-center justify-center gap-1.5 rounded-control px-4 active:opacity-85",
        boxClass,
      )}
    >
      <Text variant="labelLarge" color={textColor} numberOfLines={1}>
        {label}
      </Text>
      {external && <Icon icon={ExternalLink} size={14} color={textColor} />}
    </Pressable>
  );
}

function HeaderTrailing({
  activity,
  dismissible,
  dismissLabel,
  tone,
  onDismiss,
}: {
  readonly activity: UpdateActivity | undefined;
  readonly dismissible: boolean;
  readonly dismissLabel: string;
  readonly tone: DrawerTone;
  readonly onDismiss: () => void;
}) {
  if (dismissible) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={dismissLabel}
        onPress={onDismiss}
        className="-my-1 -mr-1 size-10 shrink-0 items-center justify-center rounded-control active:opacity-75"
      >
        <Icon icon={X} size={16} color={tone === "error" ? "onError" : "inverseOnSurface"} />
      </Pressable>
    );
  }
  if (activity?.kind === "downloading") {
    const percent = clampProgressPercent(activity.fraction);
    return (
      <View className="shrink-0 rounded-badge border border-inverse-on-surface/15 bg-inverse-on-surface/10 px-2 py-0.5">
        <Text variant="meta" color="inverseOnSurface" numeric>
          {`${percent}%`}
        </Text>
      </View>
    );
  }
  return null;
}

function DrawerTray({
  activity,
  tone,
  actionLabel,
  dismissLabel,
  fallbackLabel,
  workingLabel,
  onAccept,
  onDismiss,
  onFallback,
}: {
  readonly activity: UpdateActivity | undefined;
  readonly tone: DrawerTone;
  readonly actionLabel: string | undefined;
  readonly dismissLabel: string;
  readonly fallbackLabel: string;
  readonly workingLabel: string;
  readonly onAccept: () => void;
  readonly onDismiss: () => void;
  readonly onFallback: (() => void) | undefined;
}) {
  const kind = activity?.kind ?? "idle";
  if (kind === "working") {
    return <IndeterminateProgress label={workingLabel} />;
  }
  if (activity?.kind === "downloading") {
    return <UpdateProgress fraction={activity.fraction} tone="inverted" />;
  }
  if (kind === "permission" && actionLabel !== undefined) {
    return (
      <View className="flex-row items-center gap-2">
        <DrawerButton
          label={actionLabel}
          onPress={onAccept}
          tone={tone}
          variant="primary"
          external
        />
      </View>
    );
  }
  return (
    <>
      <View className="flex-row items-center gap-2">
        <DrawerButton label={dismissLabel} onPress={onDismiss} tone={tone} variant="text" />
        {actionLabel !== undefined && (
          <DrawerButton label={actionLabel} onPress={onAccept} tone={tone} variant="primary" />
        )}
      </View>
      {kind === "error" && onFallback !== undefined && (
        <DrawerButton
          label={fallbackLabel}
          onPress={onFallback}
          tone="error"
          variant="tonal"
          external
        />
      )}
    </>
  );
}

export function UpdateBannerView(
  props: UpdateActionProps & {
    readonly prompt: UpdatePrompt | undefined;
    readonly onDismiss: () => void;
  },
) {
  const { local, t } = useI18n();
  const placement = useBottomOverlayPlacement(space.sm);
  if (props.prompt === undefined) return null;

  const kind: ActivityKind = props.activity?.kind ?? "idle";
  const tone: DrawerTone = kind === "error" ? "error" : "info";
  const { message, action } = updateStatus[kind];
  const dismissible = kind === "idle" || kind === "error";
  const dismissLabel = t("shell.updateDismiss");
  const messageText = message === undefined ? t("shell.updateAvailable") : local(message);

  const shellClass =
    tone === "error"
      ? "border-on-error/20 bg-error"
      : "border-inverse-on-surface/15 bg-inverse-surface";
  const trayClass =
    tone === "error"
      ? "border-on-error/20 bg-on-error/10"
      : "border-inverse-on-surface/15 bg-inverse-on-surface/10";
  const fgColor: M3ColorRole = tone === "error" ? "onError" : "inverseOnSurface";

  return (
    <View className="pointer-events-box-none absolute" style={placement}>
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        className={cn("overflow-hidden rounded-panel border", shellClass)}
      >
        <View className="min-h-14 flex-row items-center gap-2.5 p-3">
          <StatusBadge kind={kind} tone={tone} />
          <Text variant="titleSmall" color={fgColor} className="min-w-0 flex-1">
            {messageText}
          </Text>
          <HeaderTrailing
            activity={props.activity}
            dismissible={dismissible}
            dismissLabel={dismissLabel}
            tone={tone}
            onDismiss={props.onDismiss}
          />
        </View>
        <View className={cn("gap-2 border-t p-3", trayClass)}>
          <DrawerTray
            activity={props.activity}
            tone={tone}
            actionLabel={action === undefined ? undefined : local(action)}
            dismissLabel={dismissLabel}
            fallbackLabel={local(updateCopy.fallback)}
            workingLabel={local(updateCopy.working)}
            onAccept={props.onAccept}
            onDismiss={props.onDismiss}
            onFallback={props.onFallback}
          />
        </View>
      </View>
    </View>
  );
}
