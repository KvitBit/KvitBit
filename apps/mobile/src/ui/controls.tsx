import * as EffectArray from "effect/Array";
import { Platform, Pressable, Switch as RNSwitch, type SwitchProps, View } from "react-native";
import { useTheme } from "../theme/theme-provider";
import { chipVariants } from "./styles";
import { Text } from "./text";

export interface Choice<T extends string> {
  readonly value: T;
  readonly label: string;
}

/** M3 segmented button / filter chips: one selected value. */
export function SegmentedChoice<T extends string>(props: {
  readonly label?: string;
  readonly value: T | null;
  readonly choices: ReadonlyArray<Choice<T>>;
  readonly onChange: (value: T) => void;
}) {
  return (
    <View className="gap-1">
      {props.label !== undefined && (
        <Text variant="labelMedium" color="onSurfaceVariant">
          {props.label}
        </Text>
      )}
      <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-2">
        {EffectArray.map(props.choices, (choice) => {
          const selected = choice.value === props.value;
          return (
            <Pressable
              key={choice.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => props.onChange(choice.value)}
              className={chipVariants({ selected })}
            >
              <Text
                variant="labelLarge"
                color={selected ? "onSecondaryContainer" : "onSurfaceVariant"}
              >
                {choice.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function SwitchRow(props: {
  readonly label: string;
  readonly description?: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <View className="min-h-12 flex-row items-center gap-3 py-1">
      <View className="flex-1">
        <Text variant="row">{props.label}</Text>
        {props.description !== undefined && (
          <Text variant="meta" color="onSurfaceVariant">
            {props.description}
          </Text>
        )}
      </View>
      <TouchSwitch
        accessibilityLabel={props.label}
        value={props.value}
        disabled={props.disabled}
        onValueChange={props.onChange}
        trackColor={{ true: theme.colors.primary, false: theme.colors.surfaceContainerHighest }}
        thumbColor={props.value ? theme.colors.onPrimary : theme.colors.outline}
      />
    </View>
  );
}

// React Native Web renders a checkbox and ignores native hitSlop. Its enclosing
// label extends activation to the padding without adding another focus stop.
export function TouchSwitch(props: SwitchProps) {
  if (Platform.OS === "web") {
    return (
      // biome-ignore lint/a11y/noLabelWithoutControl: RNSwitch renders the nested checkbox on web.
      <label className="flex min-h-12 min-w-12 items-center justify-center">
        <RNSwitch {...props} />
      </label>
    );
  }
  return <RNSwitch {...props} hitSlop={14} />;
}
