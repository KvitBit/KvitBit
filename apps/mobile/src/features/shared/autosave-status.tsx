import type { M3ColorRole } from "@kvitbit/api-contract";
import type { UiError } from "@kvitbit/ui-port/api";
import { Autosave, type AutosaveTone } from "@kvitbit/ui-port/view-models";
import { AlertTriangle, Check, CloudUpload } from "lucide-react-native";
import { ActivityIndicator, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useTheme } from "../../theme/theme-provider";
import { Button } from "../../ui/button";
import { Icon, type IconComponent } from "../../ui/icon";
import { Text } from "../../ui/text";

export interface AutosaveStatusProps {
  readonly state: Autosave<UiError>;
  readonly onRetry?: (() => void) | undefined;
  readonly onReload?: (() => void) | undefined;
}

const TONE_COLOR = {
  neutral: "onSurfaceVariant",
  busy: "onSurfaceVariant",
  success: "onSurfaceVariant",
  warning: "onSurface",
  danger: "error",
} as const satisfies { readonly [T in AutosaveTone]: M3ColorRole };

const TONE_ICON = {
  neutral: CloudUpload,
  busy: null,
  success: Check,
  warning: AlertTriangle,
  danger: AlertTriangle,
} as const satisfies { readonly [T in AutosaveTone]: IconComponent | null };

/**
 * Persistent autosave status indicator. The live region stays mounted while empty so assistive
 * tech announces transitions; Retry (Failed) and Reload (Stale) render when the state asks.
 */
export function AutosaveStatus(props: AutosaveStatusProps) {
  const { translate } = useI18n();
  const theme = useTheme();
  const view = Autosave.view(props.state);
  const color = TONE_COLOR[view.tone];
  const glyph = TONE_ICON[view.tone];
  const action = view.action;
  const onAction = action?._tag === "Retry" ? props.onRetry : props.onReload;

  return (
    <View
      testID="autosave-status"
      accessibilityLiveRegion="polite"
      className="flex-row items-center gap-2"
    >
      {view.tone === "busy" ? (
        <ActivityIndicator size="small" color={theme.colors[color]} />
      ) : glyph !== null && view.label !== null ? (
        <Icon icon={glyph} size={14} color={color} />
      ) : null}
      {view.label !== null && (
        <Text variant="bodySmall" color={color}>
          {translate({ key: view.label })}
        </Text>
      )}
      {action !== null && onAction !== undefined && (
        <Button
          testID={action._tag === "Retry" ? "autosave-retry" : "autosave-reload"}
          kind="text"
          label={translate({ key: action.label })}
          onPress={onAction}
        />
      )}
    </View>
  );
}
