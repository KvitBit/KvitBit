import * as Arr from "effect/Array";
import Check from "lucide-react-native/icons/check";
import Search from "lucide-react-native/icons/search";
import X from "lucide-react-native/icons/x";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";
import { useTheme } from "../theme/theme-provider";
import { BackdropModal } from "./backdrop-modal";
import { IconButton } from "./button";
import type { Choice } from "./controls";
import { Icon, type IconComponent } from "./icon";
import { useKeyboardFocus, useKeyboardInset, withKeyboardBottomPadding } from "./keyboard";
import { KeyboardAwareScrollView } from "./keyboard-scroll-view";
import { useMeasureSheet } from "./motion";
import { insetPadding, useWindowInsets } from "./safe-area";
import { cn, cva, fieldBoxVariants } from "./styles";
import { Text, textStyle } from "./text";

/** Inline search box: leading icon, no stacked label, trailing clear while non-empty. */
export function SearchField(props: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly clearLabel: string;
  readonly placeholder?: string;
  readonly testID?: string;
  readonly className?: string;
}) {
  const theme = useTheme();
  const [focused, setFocused] = useState<boolean>(false);
  const containerRef = useRef<ComponentRef<typeof View>>(null);
  const keyboardFocus = useKeyboardFocus(containerRef);
  return (
    <View
      ref={containerRef}
      className={cn(
        fieldBoxVariants({ state: focused === true ? "focused" : "idle" }),
        "min-h-12 pl-3",
        props.className,
      )}
    >
      <Icon icon={Search} size={20} />
      <TextInput
        accessibilityLabel={props.label}
        testID={props.testID}
        value={props.value}
        onChangeText={props.onChangeText}
        placeholder={props.placeholder}
        placeholderTextColor={theme.colors.onSurfaceVariant}
        onFocus={() => {
          setFocused(true);
          keyboardFocus.onFocus();
        }}
        onBlur={() => {
          setFocused(false);
          keyboardFocus.onBlur();
        }}
        returnKeyType="search"
        autoCorrect={false}
        className="min-w-0 flex-1 px-2 py-2 text-on-surface"
        style={textStyle(theme.fonts.bodyLarge)}
      />
      {props.value !== "" && (
        <IconButton icon={X} label={props.clearLabel} onPress={() => props.onChangeText("")} />
      )}
    </View>
  );
}

const filterChipVariants = cva(
  "min-h-12 min-w-12 flex-row items-center gap-1.5 rounded-control border px-3 active:opacity-70",
  {
    variants: {
      tone: { neutral: "", overdue: "" },
      selected: { true: "", false: "border-outline bg-transparent" },
    },
    compoundVariants: [
      {
        tone: "neutral",
        selected: true,
        class: "border-secondary-container bg-secondary-container",
      },
      { tone: "overdue", selected: true, class: "border-overdue bg-overdue-container" },
    ],
    defaultVariants: { tone: "neutral", selected: false },
  },
);

const chipTextClass = (tone: "neutral" | "overdue", selected: boolean) => {
  if (!selected) return "text-on-surface-variant";
  return tone === "overdue" ? "text-on-overdue-container" : "text-on-secondary-container";
};

type FilterChipKind = "toggle" | "picker" | "remove";

// Toggles announce selection, pickers open a list (combobox precedent: searchable-select),
// and remove chips are plain actions whose label names what they clear.
const chipAccessibility = (kind: FilterChipKind, selected: boolean, expanded: boolean) => {
  if (kind === "picker") return { role: "combobox" as const, state: { expanded } };
  return { role: "button" as const, state: kind === "toggle" ? { selected } : {} };
};

/** Compact filter pill: one-tap toggle, picker trigger, or removable chip. */
export function FilterChip(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly kind?: FilterChipKind;
  readonly expanded?: boolean;
  readonly tone?: "neutral" | "overdue";
  readonly icon?: IconComponent;
  readonly trailingIcon?: IconComponent;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}) {
  const tone = props.tone ?? "neutral";
  const iconColor = props.selected ? "onSurface" : "onSurfaceVariant";
  const a11y = chipAccessibility(props.kind ?? "toggle", props.selected, props.expanded === true);
  return (
    <Pressable
      accessibilityRole={a11y.role}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={a11y.state}
      testID={props.testID}
      hitSlop={4}
      onPress={props.onPress}
      className={filterChipVariants({ tone, selected: props.selected })}
    >
      {props.icon !== undefined && <Icon icon={props.icon} size={16} color={iconColor} />}
      <Text variant="labelLarge" numberOfLines={1} className={chipTextClass(tone, props.selected)}>
        {props.label}
      </Text>
      {props.trailingIcon !== undefined && (
        <Icon icon={props.trailingIcon} size={16} color={iconColor} />
      )}
    </Pressable>
  );
}

/**
 * A bottom sheet runs to the bottom edge and pads that inset inside itself; a dialog keeps 16dp
 * inside every inset. Side insets narrow the backdrop, so a centred max-width sheet gets no extra.
 */
const backdropPadding = (insets: EdgeInsets, bottom: boolean) =>
  bottom
    ? insetPadding({ insets, base: 0, edges: ["top", "left", "right"] })
    : insetPadding({ insets, base: 16 });

function FilterSheetPanel(props: {
  readonly bottom: boolean;
  readonly radius: number;
  readonly bottomInset: number;
  readonly keyboardInset: number;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly headerAction?: ReactNode;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
  readonly testID?: string | undefined;
}) {
  const measureSheet = useMeasureSheet();
  return (
    <View
      testID={props.testID}
      onLayout={props.bottom ? measureSheet : undefined}
      className={cn(
        "max-h-[85%] w-full bg-surface-container-low",
        props.bottom ? "max-w-xl self-center" : "max-w-sm py-2",
      )}
      style={
        props.bottom
          ? {
              borderTopLeftRadius: props.radius,
              borderTopRightRadius: props.radius,
              paddingBottom: (props.keyboardInset > 0 ? 0 : props.bottomInset) + 8,
            }
          : { borderRadius: props.radius }
      }
    >
      {props.bottom && <View className="mt-3 h-1 w-8 self-center rounded-full bg-outline" />}
      <View className="min-h-14 flex-row items-center gap-1 pr-2 pl-6">
        <Text variant="titleLarge" accessibilityRole="header" className="flex-1 text-on-surface">
          {props.title}
        </Text>
        {props.headerAction}
        <IconButton icon={X} label={props.closeLabel} onPress={props.onClose} />
      </View>
      <KeyboardAwareScrollView
        keyboardInset={props.keyboardInset}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-6 pb-4"
      >
        {props.children}
      </KeyboardAwareScrollView>
      {props.footer !== undefined && (
        <View className="border-outline-variant border-t px-6 pt-3 pb-4">{props.footer}</View>
      )}
    </View>
  );
}

/** Modal filter surface: a bottom sheet on phones, a centred dialog for wide pickers. */
export function FilterSheet(props: {
  readonly visible: boolean;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly onDismissed?: (() => void) | undefined;
  readonly placement?: "bottom" | "center";
  readonly headerAction?: ReactNode;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
  readonly testID?: string | undefined;
}) {
  const theme = useTheme();
  const insets = useWindowInsets();
  const keyboardInset = useKeyboardInset();
  const bottom = props.placement !== "center";
  const radius = theme.shape.panel + 12;
  const bottomBackdrop = backdropPadding(insets, true);
  let backdropPad = withKeyboardBottomPadding({
    padding: backdropPadding(insets, false),
    keyboardInset,
    base: 16,
  });
  if (bottom) {
    backdropPad =
      keyboardInset > 0 ? { ...bottomBackdrop, paddingBottom: keyboardInset } : bottomBackdrop;
  }
  return (
    <BackdropModal
      visible={props.visible}
      animationType={bottom ? "slide" : "fade"}
      onClose={props.onClose}
      onDismissed={props.onDismissed}
      backdropClassName={bottom ? "justify-end" : "items-center justify-center"}
      backdropStyle={backdropPad}
    >
      <FilterSheetPanel
        bottom={bottom}
        radius={radius}
        bottomInset={insets.bottom}
        keyboardInset={keyboardInset}
        title={props.title}
        closeLabel={props.closeLabel}
        onClose={props.onClose}
        headerAction={props.headerAction}
        footer={props.footer}
        testID={props.testID}
      >
        {props.children}
      </FilterSheetPanel>
    </BackdropModal>
  );
}

/** Single-select option rows for a picker sheet. */
export function ChoiceList<T extends string>(props: {
  readonly value: T;
  readonly choices: ReadonlyArray<Choice<T>>;
  readonly onChange: (value: T) => void;
}) {
  return (
    <View accessibilityRole="radiogroup">
      {Arr.map(props.choices, (choice) => {
        const selected = choice.value === props.value;
        return (
          <Pressable
            key={choice.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            onPress={() => props.onChange(choice.value)}
            className={cn(
              "min-h-12 flex-row items-center gap-3 rounded-control px-3 active:opacity-70",
              selected && "bg-secondary-container",
            )}
          >
            <Text
              variant="bodyLarge"
              className={cn("flex-1", selected ? "text-on-secondary-container" : "text-on-surface")}
            >
              {choice.label}
            </Text>
            {selected && <Icon icon={Check} size={20} color="onSecondaryContainer" />}
          </Pressable>
        );
      })}
    </View>
  );
}

/** Square 48dp filters trigger with an active-count badge. */
export function FilterMenuButton(props: {
  readonly icon: IconComponent;
  readonly label: string;
  readonly count: number;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  const active = props.count > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={active ? `${props.label} (${props.count})` : props.label}
      testID={props.testID}
      onPress={props.onPress}
      className={cn(
        "min-h-12 min-w-12 items-center justify-center rounded-control border active:opacity-70",
        active ? "border-secondary-container bg-secondary-container" : "border-outline",
      )}
    >
      <Icon
        icon={props.icon}
        size={20}
        color={active ? "onSecondaryContainer" : "onSurfaceVariant"}
      />
      {active && (
        <View className="absolute -top-1.5 -right-1.5 min-h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1">
          <Text variant="labelMedium" numeric className="text-on-primary">
            {props.count}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

/** Single-row, horizontally scrolling chip strip. */
export function FilterChipRow(props: { readonly children: ReactNode; readonly testID?: string }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-2 py-1"
      testID={props.testID}
    >
      {props.children}
    </ScrollView>
  );
}
