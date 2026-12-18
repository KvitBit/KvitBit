import type { NativeTheme } from "@kvitbit/ui-port/theme";
import { View } from "react-native";
import type { IconComponent } from "../../ui/icon";
import { cn } from "../../ui/styles";
import { Text } from "../../ui/text";

const INACTIVE_TAB_OPACITY = 0.6;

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
  return (
    <View
      testID={focused ? "tab-indicator-active" : "tab-indicator-inactive"}
      className="h-6 w-12 items-center justify-center bg-transparent"
      style={{ opacity: focused ? 1 : INACTIVE_TAB_OPACITY }}
    >
      <Glyph
        size={Math.min(size, 22)}
        color={focused ? theme.colors.primary : theme.colors.onSurfaceVariant}
        strokeWidth={focused ? 2.25 : 1.75}
      />
    </View>
  );
}

export function TabBarLabel({
  label,
  focused,
}: {
  readonly label: string;
  readonly focused: boolean;
}) {
  return (
    <Text
      variant="labelMedium"
      color={focused ? "onSurface" : "onSurfaceVariant"}
      numberOfLines={1}
      style={{
        fontWeight: focused ? "600" : "400",
        opacity: focused ? 1 : INACTIVE_TAB_OPACITY,
      }}
    >
      {label}
    </Text>
  );
}

/** 4x4 dp indicator bit below the tab label; transparent when inactive to prevent vertical jump. */
export function TabBarIndicator({
  focused,
  theme,
}: {
  readonly focused: boolean;
  readonly theme: NativeTheme;
}) {
  return (
    <View
      testID={focused ? "tab-bit-active" : "tab-bit-inactive"}
      className={cn(
        "mt-1 size-1",
        theme.style === "cozy" ? "rounded-full" : "rounded-none",
        focused ? "bg-primary" : "bg-transparent",
      )}
    />
  );
}
