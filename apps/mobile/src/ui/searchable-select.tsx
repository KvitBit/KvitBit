import {
  type CurrencyCode,
  ISO_CURRENCY_OPTIONS,
  isIsoCurrencyCode,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useI18n } from "../i18n/i18n-provider";
import { useTheme } from "../theme/theme-provider";
import { Button } from "./button";
import type { Choice } from "./controls";
import { TextField } from "./field";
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
}

/** Searchable select field backed by a modal filter list (for long lists like ISO currencies). */
export function SearchableSelect<T extends string>(props: SearchableSelectProps<T>) {
  const { t } = useI18n();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const currentLabel = useMemo(() => {
    const found = Option.getOrUndefined(
      Arr.findFirst(props.options, (option) => option.value === props.value),
    );
    return found?.label ?? props.placeholder ?? "";
  }, [props.options, props.placeholder, props.value]);

  const filtered = useMemo(() => {
    const q = Str.toLowerCase(Str.trim(query));
    if (q === "") return props.options;
    return Arr.filter(
      props.options,
      (option) =>
        Str.includes(q)(Str.toLowerCase(option.value)) ||
        Str.includes(q)(Str.toLowerCase(option.label)),
    );
  }, [props.options, query]);

  const close = () => {
    setQuery("");
    setOpen(false);
  };

  return (
    <View className="gap-1">
      <Text variant="labelMedium" color="onSurfaceVariant">
        {props.label}
      </Text>
      <Pressable
        testID={props.testID}
        accessibilityRole="combobox"
        accessibilityLabel={props.label}
        accessibilityState={{ disabled: props.disabled === true, expanded: open }}
        disabled={props.disabled === true}
        onPress={() => setOpen(true)}
        className={fieldBoxVariants({ state: "idle" })}
        style={props.disabled === true ? { opacity: 0.5 } : undefined}
      >
        <View className="flex-row items-center justify-between gap-2">
          <Text
            variant="bodyMedium"
            color={currentLabel === "" ? "onSurfaceVariant" : "onSurface"}
            numberOfLines={1}
          >
            {currentLabel}
          </Text>
          <Text variant="labelMedium" color="onSurfaceVariant">
            ▾
          </Text>
        </View>
      </Pressable>
      <Modal transparent visible={open} animationType="fade" onRequestClose={close}>
        <View
          className="flex-1 items-center justify-center p-4"
          style={{ backgroundColor: `${theme.colors.scrim}66` }}
        >
          <View
            className="max-h-[84%] w-full max-w-[560px] gap-3 bg-surface-container-high p-6"
            style={{ borderRadius: theme.shape.panel + 12 }}
          >
            <Text variant="headlineSmall">{props.label}</Text>
            <TextField
              label={t("common.action.search")}
              placeholder={props.searchPlaceholder ?? t("common.action.search")}
              value={query}
              onChangeText={setQuery}
            />
            <ScrollView keyboardShouldPersistTaps="handled" className="max-h-[360px]">
              {filtered.length === 0 ? (
                <EmptyState title={t("common.state.noMatches")} />
              ) : (
                Arr.map(filtered, (option, index) => (
                  <ListRow
                    key={option.value}
                    title={option.label}
                    divider={index < filtered.length - 1}
                    {...(option.value === props.value ? { trailing: "✓" } : {})}
                    onPress={() => {
                      props.onChange(option.value);
                      close();
                    }}
                  />
                ))
              )}
            </ScrollView>
            <View className="flex-row justify-end">
              <Button kind="text" label={t("common.action.close")} onPress={close} />
            </View>
          </View>
        </View>
      </Modal>
    </View>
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
