import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { TextInput, type TextInputProps, View } from "react-native";
import { useTheme } from "../theme/theme-provider";
import { useKeyboardFocus } from "./keyboard";
import { cn, fieldBoxVariants } from "./styles";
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
  /**
   * Controls beside the input box (e.g. an Add button). They stretch to the box height
   * and sit above the error and supporting text, so a message never shifts them.
   */
  readonly action?: ReactNode;
}

function FieldLabel(props: {
  readonly label: string;
  readonly hasError: boolean;
  readonly labelAction: ReactNode;
}) {
  const text = (
    <Text variant="labelMedium" color={props.hasError ? "error" : "onSurfaceVariant"}>
      {props.label}
    </Text>
  );
  if (props.labelAction === undefined) return text;
  return (
    <View className="flex-row items-center justify-between gap-2">
      {text}
      {props.labelAction}
    </View>
  );
}

function FieldMessage(props: {
  readonly error: string | null | undefined;
  readonly supporting: string | undefined;
  readonly hasError: boolean;
}) {
  if (props.hasError) {
    return (
      <Text variant="bodySmall" color="error" accessibilityLiveRegion="polite">
        {props.error}
      </Text>
    );
  }
  if (props.supporting === undefined) return null;
  return (
    <Text variant="bodySmall" color="onSurfaceVariant">
      {props.supporting}
    </Text>
  );
}

/** M3 outlined text field: label above, error below with an accessible live region. */
export function TextField({
  label,
  error,
  supporting,
  disabled,
  trailing,
  labelAction,
  action,
  ...input
}: TextFieldProps) {
  const theme = useTheme();
  const [focused, setFocused] = useState<boolean>(false);
  const containerRef = useRef<ComponentRef<typeof View>>(null);
  const keyboardFocus = useKeyboardFocus(containerRef);
  const c = theme.colors;
  const hasError: boolean = (error ?? "").length > 0;
  const state = hasError ? "error" : focused === true ? "focused" : "idle";
  const box = (
    <View
      className={cn(
        fieldBoxVariants({ state, disabled: disabled === true }),
        action !== undefined && "flex-1",
      )}
    >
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
  );
  return (
    <View ref={containerRef} className="gap-1">
      <FieldLabel label={label} hasError={hasError} labelAction={labelAction} />
      {action === undefined ? (
        box
      ) : (
        <View className="flex-row items-stretch gap-2">
          {box}
          {action}
        </View>
      )}
      <FieldMessage error={error} supporting={supporting} hasError={hasError} />
    </View>
  );
}
