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
  /** Inside the input box, after the text (a clear or reveal icon). */
  readonly trailing?: ReactNode;
  /** Beside the label (a small link-style action). */
  readonly labelAction?: ReactNode;
  /**
   * Controls beside the input box (e.g. an Add or Look up button). They stretch to the box height,
   * sit above the error and supporting text, and wrap under the box on narrow screens.
   */
  readonly action?: ReactNode;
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
  const hasAction: boolean = action !== undefined && action !== null && action !== false;
  let state: "error" | "focused" | "idle" = "idle";
  if (hasError) state = "error";
  else if (focused === true) state = "focused";
  // Basis, not flex-1: Yoga breaks wrap lines on flex-basis, so a zero basis would never wrap the action.
  const box = (
    <View
      className={cn(
        fieldBoxVariants({ state, disabled: disabled === true }),
        hasAction ? "shrink grow basis-40" : undefined,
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
        className="min-w-0 flex-1 px-4 py-3 text-on-surface"
        style={textStyle(theme.fonts.bodyLarge)}
      />
      {trailing}
    </View>
  );
  return (
    <View ref={containerRef} className="gap-1">
      <FieldLabel label={label} hasError={hasError} labelAction={labelAction} />
      {hasAction ? (
        <View className="flex-row flex-wrap items-stretch gap-2">
          {box}
          {action}
        </View>
      ) : (
        box
      )}
      <FieldMessage error={hasError ? error : null} supporting={supporting} />
    </View>
  );
}

export function FieldLabel({
  label,
  hasError,
  labelAction,
}: {
  readonly label: string;
  readonly hasError: boolean;
  readonly labelAction?: ReactNode;
}) {
  const text = (
    <Text variant="labelMedium" color={hasError ? "error" : "onSurfaceVariant"}>
      {label}
    </Text>
  );
  return labelAction === undefined ? (
    text
  ) : (
    <View className="flex-row items-center justify-between gap-2">
      {text}
      {labelAction}
    </View>
  );
}

/** Below the control row at full width, so an action stays aligned with the input box. */
export function FieldMessage({
  error,
  supporting,
}: {
  readonly error: string | null | undefined;
  readonly supporting: string | undefined;
}) {
  if (error !== null && error !== undefined) {
    return (
      <Text variant="bodySmall" color="error" accessibilityLiveRegion="polite">
        {error}
      </Text>
    );
  }
  return supporting === undefined ? null : (
    <Text variant="bodySmall" color="onSurfaceVariant">
      {supporting}
    </Text>
  );
}
