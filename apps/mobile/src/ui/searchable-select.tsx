import {
  type CurrencyCode,
  ISO_CURRENCY_OPTIONS,
  isIsoCurrencyCode,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import { useTheme } from "../theme/theme-provider";
import { Button } from "./button";
import type { Choice } from "./controls";
import { TextField } from "./field";
import { Icon } from "./icon";
import { useKeyboardInset, withKeyboardBottomPadding } from "./keyboard";
import { FULL_WINDOW_MODAL, useInsetPadding } from "./safe-area";
import { fieldBoxVariants } from "./styles";
import { EmptyState, ListRow } from "./surface";
import { Text } from "./text";

export interface SearchableSelectProps<T extends string> {
  readonly label: string;
  readonly value: T | null;
  readonly options: ReadonlyArray<Choice<T>>;
  readonly onChange: (value: T) => void;
  readonly placeholder?: string | undefined;
  readonly searchPlaceholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
  /** Keeps the label for screen readers and the picker title but not above the field. */
  readonly hideLabel?: boolean | undefined;
  /** Shows the filter field. Short lists such as languages turn it off. */
  readonly searchable?: boolean | undefined;
  /**
   * Expands the options under the field instead of opening a Modal. Use it inside another
   * Modal: a second, nested RN Modal may fail to present or may block touches on iOS.
   */
  readonly inline?: boolean | undefined;
}

const filterOptions = <T extends string>(
  options: ReadonlyArray<Choice<T>>,
  query: string,
): ReadonlyArray<Choice<T>> => {
  const q = Str.toLowerCase(Str.trim(query));
  if (q === "") return options;
  return Arr.filter(
    options,
    (option) =>
      Str.includes(q)(Str.toLowerCase(option.value)) ||
      Str.includes(q)(Str.toLowerCase(option.label)),
  );
};

function SelectTrigger(props: {
  readonly label: string;
  readonly currentLabel: string;
  readonly open: boolean;
  readonly disabled: boolean;
  readonly testID?: string | undefined;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="combobox"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled, expanded: props.open }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={fieldBoxVariants({ state: props.open ? "focused" : "idle" })}
      style={props.disabled ? { opacity: 0.5 } : undefined}
    >
      {/* The field box is a row with no padding: this row must grow and pad itself, as
          TextField's input does, or the chevron hugs the label at the left edge. */}
      <View className="flex-1 flex-row items-center gap-2 px-4">
        <Text
          variant="bodyMedium"
          color={props.currentLabel === "" ? "onSurfaceVariant" : "onSurface"}
          numberOfLines={1}
          className="flex-1"
        >
          {props.currentLabel}
        </Text>
        <Icon icon={props.open ? ChevronUp : ChevronDown} size={18} />
      </View>
    </Pressable>
  );
}

interface OptionsPanelProps<T extends string> {
  readonly options: ReadonlyArray<Choice<T>>;
  readonly value: T | null;
  readonly searchable: boolean;
  readonly searchPlaceholder?: string | undefined;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onSelect: (value: T) => void;
}

function OptionRows<T extends string>(props: {
  readonly options: ReadonlyArray<Choice<T>>;
  readonly value: T | null;
  readonly onSelect: (value: T) => void;
}) {
  const { t } = useI18n();
  if (props.options.length === 0) return <EmptyState title={t("common.state.noMatches")} />;
  return (
    <>
      {Arr.map(props.options, (option, index) => (
        <ListRow
          key={option.value}
          title={option.label}
          divider={index < props.options.length - 1}
          {...(option.value === props.value ? { trailing: "✓" } : {})}
          onPress={() => props.onSelect(option.value)}
        />
      ))}
    </>
  );
}

function SearchInput(props: {
  readonly placeholder?: string | undefined;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
}) {
  const { t } = useI18n();
  return (
    <TextField
      label={t("common.action.search")}
      placeholder={props.placeholder ?? t("common.action.search")}
      value={props.query}
      onChangeText={props.onQueryChange}
    />
  );
}

function OptionsPanel<T extends string>(
  props: OptionsPanelProps<T> & { readonly scroll: boolean },
) {
  const rows = (
    <OptionRows
      options={filterOptions(props.options, props.query)}
      value={props.value}
      onSelect={props.onSelect}
    />
  );
  return (
    <>
      {props.searchable && (
        <SearchInput
          placeholder={props.searchPlaceholder}
          query={props.query}
          onQueryChange={props.onQueryChange}
        />
      )}
      {props.scroll ? (
        <ScrollView keyboardShouldPersistTaps="handled" className="max-h-90">
          {rows}
        </ScrollView>
      ) : (
        rows
      )}
    </>
  );
}

function OptionsModal(props: {
  readonly visible: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const keyboardInset = useKeyboardInset();
  const padding = withKeyboardBottomPadding({
    padding: useInsetPadding({ base: 16 }),
    keyboardInset,
    base: 16,
  });
  return (
    <Modal
      transparent
      visible={props.visible}
      animationType="fade"
      onRequestClose={props.onClose}
      {...FULL_WINDOW_MODAL}
    >
      <View
        className="flex-1 items-center justify-center"
        style={{ backgroundColor: `${theme.colors.scrim}66`, ...padding }}
      >
        <View
          className="max-h-[84%] w-full max-w-xl gap-3 bg-surface-container-high p-6"
          style={{ borderRadius: theme.shape.panel + 12 }}
        >
          <Text variant="headlineSmall">{props.title}</Text>
          {props.children}
          <View className="flex-row justify-end">
            <Button kind="text" label={t("common.action.close")} onPress={props.onClose} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export interface SearchableSelectViewProps<T extends string> extends SearchableSelectProps<T> {
  readonly open: boolean;
  readonly query: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onQueryChange: (query: string) => void;
}

/** Stateless body of `SearchableSelect`; the open flag and filter text come from the caller. */
export function SearchableSelectView<T extends string>(props: SearchableSelectViewProps<T>) {
  const theme = useTheme();
  const current = Option.getOrUndefined(
    Arr.findFirst(props.options, (option) => option.value === props.value),
  );
  const close = () => {
    props.onQueryChange("");
    props.onOpenChange(false);
  };
  const panel = (scroll: boolean) => (
    <OptionsPanel
      options={props.options}
      value={props.value}
      searchable={props.searchable !== false}
      searchPlaceholder={props.searchPlaceholder}
      query={props.query}
      onQueryChange={props.onQueryChange}
      onSelect={(value) => {
        props.onChange(value);
        close();
      }}
      scroll={scroll}
    />
  );
  return (
    <View className="gap-1">
      {props.hideLabel !== true && (
        <Text variant="labelMedium" color="onSurfaceVariant">
          {props.label}
        </Text>
      )}
      <SelectTrigger
        label={props.label}
        currentLabel={current?.label ?? props.placeholder ?? ""}
        open={props.open}
        disabled={props.disabled === true}
        testID={props.testID}
        onPress={() => (props.open ? close() : props.onOpenChange(true))}
      />
      {props.inline === true ? (
        props.open && (
          <View
            className="gap-2 border border-outline-variant bg-surface-container-lowest p-2"
            style={{ borderRadius: theme.shape.control }}
          >
            {panel(false)}
          </View>
        )
      ) : (
        <OptionsModal visible={props.open} title={props.label} onClose={close}>
          {panel(true)}
        </OptionsModal>
      )}
    </View>
  );
}

/** Select field with a filterable option list, in a Modal or expanded inline. */
export function SearchableSelect<T extends string>(props: SearchableSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  return (
    <SearchableSelectView
      {...props}
      open={open}
      query={query}
      onOpenChange={setOpen}
      onQueryChange={setQuery}
    />
  );
}

export interface CurrencySelectProps {
  readonly label: string;
  readonly value: CurrencyCode | string | null;
  readonly onChange: (currency: CurrencyCode) => void;
  readonly disabled?: boolean;
  readonly testID?: string;
}

/** Searchable ISO 4217 currency select. */
export function CurrencySelect(props: CurrencySelectProps) {
  const selected = props.value !== null && isIsoCurrencyCode(props.value) ? props.value : null;
  return (
    <SearchableSelect<CurrencyCode>
      label={props.label}
      value={selected}
      options={ISO_CURRENCY_OPTIONS}
      onChange={props.onChange}
      disabled={props.disabled}
      testID={props.testID}
    />
  );
}
