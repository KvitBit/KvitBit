import type { NativeTheme } from "@kvitbit/ui-port/theme";
import { Text as RNText, View } from "react-native";
import type { IconComponent } from "../../ui/icon";
import { cn } from "../../ui/styles";
import { textStyle } from "../../ui/text-style";
import { activeTabIndicatorTone } from "./tab-bar-model";

const ACTIVE_PILL_BG = {
  secondaryContainer: "bg-secondary-container",
  primary: "bg-primary",
} as const;

export function TabBarIcon({
  icon: Glyph,
  focused,
  size,
  theme,
}: {
  readonly icon: IconComponent;
  readonly focused: boolean;
  readonly size: number;
  readonly theme: NativeTheme;
}) {
  const active = activeTabIndicatorTone(theme);
  return (
    <View
      testID={focused ? "tab-indicator-active" : "tab-indicator-inactive"}
      className={cn(
        "h-8 w-14 items-center justify-center",
        theme.style === "cozy" ? "rounded-full" : "rounded-control",
        focused ? ACTIVE_PILL_BG[active.surface] : "bg-transparent",
      )}
    >
      <Glyph
        size={Math.min(size, 22)}
        color={focused ? active.iconColor : theme.colors.onSurfaceVariant}
        strokeWidth={focused ? 2.25 : 1.75}
      />
    </View>
  );
}

export function TabBarLabel({
  label,
  focused,
  theme,
}: {
  readonly label: string;
  readonly focused: boolean;
  readonly theme: NativeTheme;
}) {
  return (
    <RNText
      numberOfLines={1}
      maxFontSizeMultiplier={2}
      className="mt-0.5"
      style={[
        textStyle(theme.fonts.labelSmall),
        {
          fontWeight: focused ? "600" : "400",
          color: focused ? theme.colors.onSurface : theme.colors.onSurfaceVariant,
        },
      ]}
    >
      {label}
    </RNText>
  );
}
