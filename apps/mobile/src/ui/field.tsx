import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { TextInput, type TextInputProps, View } from "react-native";
import { useTheme } from "../theme/theme-provider";
import { useKeyboardFocus } from "./keyboard";
import { fieldBoxVariants } from "./styles";
import { Text, textStyle } from "./text";

export interface TextFieldProps
  extends Omit<TextInputProps, "style" | "value" | "onChangeText" | "editable"> {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  /** Field-level error (already translated). */
  readonly error?: string | null;
  readonly supporting?: string | undefined;
  readonly disabled?: boolean;
  readonly trailing?: ReactNode;
  readonly labelAction?: ReactNode;
}

/** M3 outlined text field: label above, error below with an accessible live region. */
export function TextField({
  label,
  error,
  supporting,
  disabled,
  trailing,
  labelAction,
  ...input
}: TextFieldProps) {
  const theme = useTheme();
  const [focused, setFocused] = useState<boolean>(false);
  const containerRef = useRef<ComponentRef<typeof View>>(null);
  const keyboardFocus = useKeyboardFocus(containerRef);
  const c = theme.colors;
  const hasError: boolean = (error ?? "").length > 0;
  const state = hasError ? "error" : focused === true ? "focused" : "idle";
  return (
    <View ref={containerRef} className="gap-1">
      {labelAction === undefined ? (
        <Text variant="labelMedium" color={hasError ? "error" : "onSurfaceVariant"}>
          {label}
        </Text>
      ) : (
        <View className="flex-row items-center justify-between gap-2">
          <Text variant="labelMedium" color={hasError ? "error" : "onSurfaceVariant"}>
            {label}
          </Text>
          {labelAction}
        </View>
      )}
      <View className={fieldBoxVariants({ state, disabled: disabled === true })}>
        <TextInput
          {...input}
          accessibilityLabel={label}
          editable={disabled !== true}
          onFocus={(e) => {
            setFocused(true);
            keyboardFocus.onFocus();
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            keyboardFocus.onBlur();
            input.onBlur?.(e);
          }}
          placeholderTextColor={c.onSurfaceVariant}
          className="flex-1 px-4 py-3 text-on-surface"
          style={textStyle(theme.fonts.bodyLarge)}
        />
        {trailing}
      </View>
      {hasError ? (
        <Text variant="bodySmall" color="error" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : supporting === undefined ? null : (
        <Text variant="bodySmall" color="onSurfaceVariant">
          {supporting}
        </Text>
      )}
    </View>
  );
}
