import Info from "lucide-react-native/icons/info";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useTheme } from "../../theme/theme-provider";
import { Text } from "../../ui";

/** Compact ⓘ button that reveals a concise hint on tap instead of inline filler paragraphs. */
export function InfoHint({
  text,
  label,
  testID,
}: {
  readonly text: string;
  readonly label?: string;
  readonly testID?: string;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState<boolean>(false);
  const isOpen = open === true;
  return (
    <View className="items-start">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label ?? text}
        accessibilityState={{ expanded: isOpen }}
        hitSlop={10}
        testID={testID}
        onPress={() => setOpen((current) => !current)}
        className="size-6 items-center justify-center rounded-full border border-outline-variant bg-surface-container-low active:opacity-70"
      >
        <Info size={13} color={isOpen ? theme.colors.primary : theme.colors.onSurfaceVariant} />
      </Pressable>
      {isOpen && (
        <View className="mt-1.5 rounded-control border border-outline-variant bg-surface-container px-3 py-2">
          <Text variant="bodySmall" color="onSurfaceVariant">
            {text}
          </Text>
        </View>
      )}
    </View>
  );
}
