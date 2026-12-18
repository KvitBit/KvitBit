import * as Arr from "effect/Array";
import * as Str from "effect/String";
import Clock from "lucide-react-native/icons/clock";
import Minus from "lucide-react-native/icons/minus";
import Plus from "lucide-react-native/icons/plus";
import { useState } from "react";
import { Keyboard, Platform, Pressable, View } from "react-native";
import type { LocalCopy } from "../i18n/i18n-context";
import { useI18n } from "../i18n/i18n-provider";
import { useTheme } from "../theme/theme-provider";
import { Button, IconButton } from "./button";
import { FieldLabel, FieldMessage } from "./field";
import { Icon } from "./icon";
import { PickerSurface } from "./picker-surface";
import { cn, fieldBoxState, fieldBoxVariants } from "./styles";
import { Text } from "./text";
import {
  formatTime24,
  HOUR_ROWS,
  initialTimeOfDay,
  MINUTE_ROWS,
  stepHour,
  stepMinute,
  type TimeOfDay,
} from "./time-field-model";

export interface TimeFieldProps {
  readonly label: string;
  /** 24-hour time `HH:MM` or `""`. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onBlur?: (() => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly error?: string | null | undefined;
  readonly supporting?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly inline?: boolean | undefined;
  readonly testID?: string | undefined;
}

const COPY = {
  selectTime: {
    cs: "Vyberte čas",
    en: "Select time",
    pl: "Wybierz godzinę",
    sk: "Vyberte čas",
    uk: "Виберіть час",
    vi: "Chọn giờ",
  },
  hour: {
    cs: "Hodina",
    en: "Hour",
    pl: "Godzina",
    sk: "Hodina",
    uk: "Година",
    vi: "Giờ",
  },
  minute: {
    cs: "Minuta",
    en: "Minute",
    pl: "Minuta",
    sk: "Minúta",
    uk: "Хвилина",
    vi: "Phút",
  },
  prevHour: {
    cs: "Předchozí hodina",
    en: "Previous hour",
    pl: "Poprzednia godzina",
    sk: "Predchádzajúca hodina",
    uk: "Попередня година",
    vi: "Giờ trước",
  },
  nextHour: {
    cs: "Další hodina",
    en: "Next hour",
    pl: "Następna godzina",
    sk: "Ďalšia hodina",
    uk: "Наступна година",
    vi: "Giờ sau",
  },
  prevMinute: {
    cs: "Předchozí minuta",
    en: "Previous minute",
    pl: "Poprzednia minuta",
    sk: "Predchádzajúca minúta",
    uk: "Попередня хвилина",
    vi: "Phút trước",
  },
  nextMinute: {
    cs: "Další minuta",
    en: "Next minute",
    pl: "Następna minuta",
    sk: "Ďalšia minúta",
    uk: "Наступна хвилина",
    vi: "Phút sau",
  },
} satisfies Readonly<Record<string, LocalCopy>>;

const pad2 = (n: number): string => Str.padStart(2, "0")(String(n));

function WebTimeField(props: TimeFieldProps) {
  const theme = useTheme();
  const [focused, setFocused] = useState<boolean>(false);
  const disabled = props.disabled === true;
  const hasError = (props.error ?? "").length > 0;

  return (
    <View className="gap-1">
      <FieldLabel label={props.label} hasError={hasError} />
      <View
        className={fieldBoxVariants({
          state: fieldBoxState({ hasError, active: focused }),
          disabled,
        })}
      >
        <input
          type="time"
          aria-label={props.label}
          data-testid={props.testID}
          value={props.value}
          disabled={disabled}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            props.onBlur?.();
          }}
          onChange={(event) => {
            props.onChange(event.target.value);
          }}
          className={cn(
            "min-h-14 min-w-0 flex-1 border-0 bg-transparent px-4 py-3 text-base text-on-surface tabular-nums outline-none",
            theme.dark ? "scheme-dark" : "scheme-light",
          )}
        />
      </View>
      <FieldMessage error={hasError ? props.error : null} supporting={props.supporting} />
    </View>
  );
}

function StepperUnit(props: {
  readonly label: string;
  readonly valueText: string;
  readonly active: boolean;
  readonly decLabel: string;
  readonly incLabel: string;
  readonly decTestID?: string | undefined;
  readonly incTestID?: string | undefined;
  readonly selectTestID?: string | undefined;
  readonly onSelect: () => void;
  readonly onDec: () => void;
  readonly onInc: () => void;
}) {
  return (
    <View className="flex-1 items-center gap-1">
      <Text variant="labelMedium" color="onSurfaceVariant">
        {props.label}
      </Text>
      <View className="flex-row items-center gap-1">
        <IconButton
          icon={Minus}
          label={props.decLabel}
          testID={props.decTestID}
          onPress={props.onDec}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${props.label} ${props.valueText}`}
          accessibilityState={{ selected: props.active }}
          testID={props.selectTestID}
          onPress={props.onSelect}
          className={cn(
            "min-h-14 min-w-16 items-center justify-center rounded-control border px-3",
            props.active
              ? "border-primary bg-primary-container"
              : "border-outline-variant bg-surface-container-lowest",
          )}
        >
          <Text
            variant="headlineMedium"
            numeric
            color={props.active ? "onPrimaryContainer" : "onSurface"}
          >
            {props.valueText}
          </Text>
        </Pressable>
        <IconButton
          icon={Plus}
          label={props.incLabel}
          testID={props.incTestID}
          onPress={props.onInc}
        />
      </View>
    </View>
  );
}

function NumberGrid(props: {
  readonly rows: ReadonlyArray<ReadonlyArray<number>>;
  readonly selected: number;
  readonly unitLabel: string;
  readonly testIDPrefix?: string | undefined;
  readonly onPick: (value: number) => void;
}) {
  return (
    <View className="gap-1.5">
      {Arr.map(props.rows, (row) => (
        <View key={String(row[0] ?? 0)} className="flex-row gap-1.5">
          {Arr.map(row, (entry) => {
            const label = pad2(entry);
            const selected = entry === props.selected;
            return (
              <Pressable
                key={entry}
                accessibilityRole="button"
                accessibilityLabel={`${props.unitLabel} ${label}`}
                accessibilityState={{ selected }}
                testID={
                  props.testIDPrefix === undefined ? undefined : `${props.testIDPrefix}-${label}`
                }
                onPress={() => props.onPick(entry)}
                className={cn(
                  "min-h-12 flex-1 items-center justify-center rounded-control border",
                  selected ? "border-primary bg-primary" : "border-outline-variant bg-transparent",
                )}
              >
                <Text variant="labelLarge" numeric color={selected ? "onPrimary" : "onSurface"}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function TimePickerBody(props: {
  readonly label: string;
  readonly draft: TimeOfDay;
  readonly part: "hour" | "minute";
  readonly testID?: string | undefined;
  readonly onSelectPart: (part: "hour" | "minute") => void;
  readonly onChangeDraft: (next: TimeOfDay) => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { t, local } = useI18n();
  const prefix = props.testID;

  return (
    <>
      <Text variant="headlineSmall">{props.label}</Text>
      <View className="flex-row items-end gap-2">
        <StepperUnit
          label={local(COPY.hour)}
          valueText={pad2(props.draft.hour)}
          active={props.part === "hour"}
          decLabel={local(COPY.prevHour)}
          incLabel={local(COPY.nextHour)}
          decTestID={prefix === undefined ? undefined : `${prefix}-hour-dec`}
          incTestID={prefix === undefined ? undefined : `${prefix}-hour-inc`}
          selectTestID={prefix === undefined ? undefined : `${prefix}-part-hour`}
          onSelect={() => props.onSelectPart("hour")}
          onDec={() =>
            props.onChangeDraft({
              ...props.draft,
              hour: stepHour({ hour: props.draft.hour, delta: -1 }),
            })
          }
          onInc={() =>
            props.onChangeDraft({
              ...props.draft,
              hour: stepHour({ hour: props.draft.hour, delta: 1 }),
            })
          }
        />
        <View className="pb-3">
          <Text variant="headlineMedium" numeric color="onSurfaceVariant">
            :
          </Text>
        </View>
        <StepperUnit
          label={local(COPY.minute)}
          valueText={pad2(props.draft.minute)}
          active={props.part === "minute"}
          decLabel={local(COPY.prevMinute)}
          incLabel={local(COPY.nextMinute)}
          decTestID={prefix === undefined ? undefined : `${prefix}-minute-dec`}
          incTestID={prefix === undefined ? undefined : `${prefix}-minute-inc`}
          selectTestID={prefix === undefined ? undefined : `${prefix}-part-minute`}
          onSelect={() => props.onSelectPart("minute")}
          onDec={() =>
            props.onChangeDraft({
              ...props.draft,
              minute: stepMinute({ minute: props.draft.minute, delta: -1 }),
            })
          }
          onInc={() =>
            props.onChangeDraft({
              ...props.draft,
              minute: stepMinute({ minute: props.draft.minute, delta: 1 }),
            })
          }
        />
      </View>

      {props.part === "hour" ? (
        <NumberGrid
          rows={HOUR_ROWS}
          selected={props.draft.hour}
          unitLabel={local(COPY.hour)}
          testIDPrefix={prefix === undefined ? undefined : `${prefix}-hour`}
          onPick={(hour) => {
            props.onChangeDraft({ ...props.draft, hour });
            props.onSelectPart("minute");
          }}
        />
      ) : (
        <NumberGrid
          rows={MINUTE_ROWS}
          selected={props.draft.minute}
          unitLabel={local(COPY.minute)}
          testIDPrefix={prefix === undefined ? undefined : `${prefix}-minute`}
          onPick={(minute) => props.onChangeDraft({ ...props.draft, minute })}
        />
      )}

      <View className="flex-row justify-end gap-2 pt-1">
        <Button kind="text" label={t("common.action.cancel")} onPress={props.onCancel} />
        <Button
          kind="filled"
          label={t("common.action.ok")}
          testID={prefix === undefined ? undefined : `${prefix}-confirm`}
          onPress={props.onConfirm}
        />
      </View>
    </>
  );
}

function NativeTimeField(props: TimeFieldProps) {
  const { local } = useI18n();
  const [open, setOpen] = useState<boolean>(false);
  const [part, setPart] = useState<"hour" | "minute">("hour");
  const [draft, setDraft] = useState<TimeOfDay>(() => initialTimeOfDay({ value: props.value }));

  const disabled = props.disabled === true;
  const hasError = (props.error ?? "").length > 0;
  const trimmed = Str.trim(props.value);
  const placeholderText = props.placeholder ?? local(COPY.selectTime);

  const openPicker = () => {
    Keyboard.dismiss();
    setDraft(initialTimeOfDay({ value: props.value }));
    setPart("hour");
    setOpen(true);
  };

  const closePicker = () => setOpen(false);

  const confirm = () => {
    const next = formatTime24(draft);
    if (next !== trimmed) {
      props.onChange(next);
      props.onBlur?.();
    }
    closePicker();
  };

  return (
    <View className="gap-1">
      <FieldLabel label={props.label} hasError={hasError} />
      <View
        className={fieldBoxVariants({ state: fieldBoxState({ hasError, active: open }), disabled })}
      >
        <Pressable
          testID={props.testID}
          accessibilityRole="combobox"
          accessibilityLabel={props.label}
          accessibilityState={{ disabled, expanded: open }}
          disabled={disabled}
          onPress={() => (open ? closePicker() : openPicker())}
          className="min-h-14 flex-1 flex-row items-center gap-2 px-4"
        >
          <Text
            variant="bodyLarge"
            numeric
            color={trimmed === "" ? "onSurfaceVariant" : "onSurface"}
            numberOfLines={1}
            className="flex-1"
          >
            {trimmed === "" ? placeholderText : trimmed}
          </Text>
          <Icon icon={Clock} size={18} color={open ? "primary" : "onSurfaceVariant"} />
        </Pressable>
      </View>
      <FieldMessage error={hasError ? props.error : null} supporting={props.supporting} />
      <PickerSurface inline={props.inline === true} open={open} onClose={closePicker}>
        <TimePickerBody
          label={props.label}
          draft={draft}
          part={part}
          testID={props.testID}
          onSelectPart={setPart}
          onChangeDraft={setDraft}
          onCancel={closePicker}
          onConfirm={confirm}
        />
      </PickerSurface>
    </View>
  );
}

/** M3 24-hour time picker field (`HH:MM` value, native `<input type="time">` on web). */
export function TimeField(props: TimeFieldProps) {
  return Platform.OS === "web" ? <WebTimeField {...props} /> : <NativeTimeField {...props} />;
}
