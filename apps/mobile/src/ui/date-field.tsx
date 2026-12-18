import type { IsoDate } from "@kvitbit/domain/contract";
import { formatDate, formatMonth, parseIsoDate } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import Calendar from "lucide-react-native/icons/calendar";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import Pencil from "lucide-react-native/icons/pencil";
import X from "lucide-react-native/icons/x";
import { type ReactNode, useState } from "react";
import { Keyboard, Platform, Pressable, View } from "react-native";
import type { LocalCopy } from "../i18n/i18n-context";
import { useI18n } from "../i18n/i18n-provider";
import { useTheme } from "../theme/theme-provider";
import { Button, IconButton } from "./button";
import {
  type CalendarCell,
  formatDateTrigger,
  initialMonthYear,
  isDateOutOfRange,
  type MonthYear,
  monthWeeks,
  shiftMonth,
  todayIsoDate,
  weekdayHeaders,
  yearPage,
  yearPageStart,
} from "./date-field-model";
import { FieldLabel, FieldMessage, TextField } from "./field";
import { Icon } from "./icon";
import { PickerSurface } from "./picker-surface";
import { cn, fieldBoxState, fieldBoxVariants } from "./styles";
import { Text } from "./text";

export interface DateFieldProps {
  readonly label: string;
  /** ISO calendar date (`YYYY-MM-DD`) or `""` when empty. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Fires after a date is picked, cleared, or committed from direct entry. */
  readonly onBlur?: (() => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly error?: string | null | undefined;
  readonly supporting?: string | undefined;
  readonly disabled?: boolean | undefined;
  /** Allows clearing the value back to `""` (for optional dates). */
  readonly clearable?: boolean | undefined;
  /** Inclusive ISO date bounds (`YYYY-MM-DD`). */
  readonly minDate?: string | undefined;
  readonly maxDate?: string | undefined;
  /**
   * Expands the calendar panel under the field instead of opening a Modal. Use inside
   * another Modal so RN never nests two Modals.
   */
  readonly inline?: boolean | undefined;
  readonly labelAction?: ReactNode;
  readonly testID?: string | undefined;
}

type PickerMode = "calendar" | "year" | "input";

const COPY = {
  selectDate: {
    cs: "Vyberte datum",
    en: "Select date",
    pl: "Wybierz datę",
    sk: "Vyberte dátum",
    uk: "Виберіть дату",
    vi: "Chọn ngày",
  },
  prevMonth: {
    cs: "Předchozí měsíc",
    en: "Previous month",
    pl: "Poprzedni miesiąc",
    sk: "Predchádzajúci mesiac",
    uk: "Попередній місяць",
    vi: "Tháng trước",
  },
  nextMonth: {
    cs: "Další měsíc",
    en: "Next month",
    pl: "Następny miesiąc",
    sk: "Ďalší mesiac",
    uk: "Наступний місяць",
    vi: "Tháng sau",
  },
  prevYears: {
    cs: "Předchozí roky",
    en: "Previous years",
    pl: "Poprzednie lata",
    sk: "Predchádzajúce roky",
    uk: "Попередні роки",
    vi: "Các năm trước",
  },
  nextYears: {
    cs: "Další roky",
    en: "Next years",
    pl: "Następne lata",
    sk: "Ďalšie roky",
    uk: "Наступні роки",
    vi: "Các năm sau",
  },
  chooseYear: {
    cs: "Vybrat rok",
    en: "Choose year",
    pl: "Wybierz rok",
    sk: "Vybrať rok",
    uk: "Вибрати рік",
    vi: "Chọn năm",
  },
  switchToInput: {
    cs: "Zadat datum ručně",
    en: "Enter date manually",
    pl: "Wpisz datę ręcznie",
    sk: "Zadať dátum ručne",
    uk: "Ввести дату вручну",
    vi: "Nhập ngày thủ công",
  },
  switchToCalendar: {
    cs: "Přepnout na kalendář",
    en: "Switch to calendar",
    pl: "Przełącz na kalendarz",
    sk: "Prepnúť na kalendár",
    uk: "Перемкнути на календар",
    vi: "Chuyển sang lịch",
  },
  invalidDate: {
    cs: "Použijte datum RRRR-MM-DD.",
    en: "Use YYYY-MM-DD date format.",
    pl: "Wpisz datę w formacie RRRR-MM-DD.",
    sk: "Zadajte dátum vo formáte RRRR-MM-DD.",
    uk: "Введіть дату у форматі РРРР-ММ-ДД.",
    vi: "Nhập ngày theo định dạng YYYY-MM-DD.",
  },
  outOfRange: {
    cs: "Datum je mimo povolený rozsah.",
    en: "Date is outside the allowed range.",
    pl: "Data jest poza dozwolonym zakresem.",
    sk: "Dátum je mimo povoleného rozsahu.",
    uk: "Дата виходить за допустимі межі.",
    vi: "Ngày nằm ngoài phạm vi cho phép.",
  },
} satisfies Readonly<Record<string, LocalCopy>>;

/** M3 calendar date picker field (ISO `YYYY-MM-DD` value, locale-formatted display, native `<input type="date">` on web). */
export function DateField(props: DateFieldProps) {
  return Platform.OS === "web" ? <WebDateField {...props} /> : <NativeDateField {...props} />;
}

function NativeDateField(props: DateFieldProps) {
  const { locale, local } = useI18n();
  const state = useDateFieldState(props);
  const disabled = props.disabled === true;
  const clearable = props.clearable === true;
  const hasError = (props.error ?? "").length > 0;
  const displayText = formatDateTrigger({ value: props.value, locale });

  return (
    <View className="gap-1">
      <FieldLabel label={props.label} hasError={hasError} labelAction={props.labelAction} />
      <DateFieldTrigger
        label={props.label}
        displayText={displayText}
        placeholderText={props.placeholder ?? local(COPY.selectDate)}
        open={state.open}
        disabled={disabled}
        hasError={hasError}
        canClear={clearable && props.value !== "" && !disabled}
        testID={props.testID}
        onToggle={state.toggle}
        onClear={() => state.commit("")}
      />
      <FieldMessage error={hasError ? props.error : null} supporting={props.supporting} />
      <PickerSurface inline={props.inline === true} open={state.open} onClose={state.close}>
        <DatePickerBody
          label={props.label}
          value={props.value}
          displayText={displayText}
          todayIso={state.todayIso}
          clearable={clearable}
          minDate={props.minDate}
          maxDate={props.maxDate}
          testID={props.testID}
          mode={state.mode}
          viewMonth={state.viewMonth}
          yearStart={state.yearStart}
          draftText={state.draftText}
          draftError={state.draftError}
          onToggleInput={state.toggleInputMode}
          onChangeMonth={state.setViewMonth}
          onOpenYears={state.openYears}
          onShiftYears={state.shiftYears}
          onPickYear={state.pickYear}
          onCloseYears={state.closeYears}
          onChangeDraft={state.changeDraft}
          onConfirmManual={state.confirmManual}
          onPick={state.commit}
          onClose={state.close}
        />
      </PickerSurface>
    </View>
  );
}

interface DatePickerState {
  readonly open: boolean;
  readonly mode: PickerMode;
  readonly viewMonth: MonthYear;
  readonly yearStart: number;
  readonly draftText: string;
  readonly draftError: string | null;
}

function initialPickerState(value: string, todayIso: IsoDate): DatePickerState {
  const viewMonth = initialMonthYear({ value, today: todayIso });
  return {
    open: false,
    mode: "calendar",
    viewMonth,
    yearStart: yearPageStart(viewMonth.year),
    draftText: value,
    draftError: null,
  };
}

function useDateFieldState(props: DateFieldProps) {
  const { local } = useI18n();
  const todayIso = todayIsoDate();
  const [state, setState] = useState<DatePickerState>(() =>
    initialPickerState(props.value, todayIso),
  );

  const close = () => setState((prev) => ({ ...prev, open: false, draftError: null }));

  const toggle = () => {
    if (!state.open) Keyboard.dismiss();
    setState((prev) =>
      prev.open
        ? { ...prev, open: false, draftError: null }
        : { ...initialPickerState(props.value, todayIso), open: true },
    );
  };

  const commit = (next: string) => {
    if (next !== props.value) {
      props.onChange(next);
      props.onBlur?.();
    }
    close();
  };

  const confirmManual = () => {
    const checked = validateManualDate({
      raw: state.draftText,
      clearable: props.clearable === true,
      minDate: props.minDate,
      maxDate: props.maxDate,
    });
    if (checked.ok) {
      commit(checked.value);
      return;
    }
    const copy = checked.reason === "range" ? COPY.outOfRange : COPY.invalidDate;
    setState((prev) => ({ ...prev, draftError: local(copy) }));
  };

  return {
    ...state,
    todayIso,
    setViewMonth: (viewMonth: MonthYear) => setState((prev) => ({ ...prev, viewMonth })),
    toggle,
    close,
    commit,
    confirmManual,
    toggleInputMode: () =>
      setState((prev) => ({
        ...prev,
        draftText: props.value,
        draftError: null,
        mode: prev.mode === "input" ? "calendar" : "input",
      })),
    openYears: () =>
      setState((prev) => ({
        ...prev,
        yearStart: yearPageStart(prev.viewMonth.year),
        mode: "year",
      })),
    shiftYears: (delta: number) =>
      setState((prev) => ({ ...prev, yearStart: prev.yearStart + delta })),
    pickYear: (year: number) =>
      setState((prev) => ({
        ...prev,
        viewMonth: { ...prev.viewMonth, year },
        mode: "calendar",
      })),
    closeYears: () => setState((prev) => ({ ...prev, mode: "calendar" })),
    changeDraft: (draftText: string) =>
      setState((prev) => ({ ...prev, draftText, draftError: null })),
  };
}

function DateFieldTrigger(props: {
  readonly label: string;
  readonly displayText: string | null;
  readonly placeholderText: string;
  readonly open: boolean;
  readonly disabled: boolean;
  readonly hasError: boolean;
  readonly canClear: boolean;
  readonly testID?: string | undefined;
  readonly onToggle: () => void;
  readonly onClear: () => void;
}) {
  const { t } = useI18n();
  const clearTestID = props.testID === undefined ? undefined : `${props.testID}-clear`;

  return (
    <View
      className={fieldBoxVariants({
        state: fieldBoxState({ hasError: props.hasError, active: props.open }),
        disabled: props.disabled,
      })}
    >
      <Pressable
        testID={props.testID}
        accessibilityRole="combobox"
        accessibilityLabel={props.label}
        accessibilityState={{ disabled: props.disabled, expanded: props.open }}
        disabled={props.disabled}
        onPress={props.onToggle}
        className="min-h-14 flex-1 flex-row items-center gap-2 px-4"
      >
        <Text
          variant="bodyLarge"
          numeric
          color={props.displayText === null ? "onSurfaceVariant" : "onSurface"}
          numberOfLines={1}
          className="flex-1"
        >
          {props.displayText ?? props.placeholderText}
        </Text>
        <Icon icon={Calendar} size={18} color={props.open ? "primary" : "onSurfaceVariant"} />
      </Pressable>
      {props.canClear && (
        <IconButton
          icon={X}
          label={t("common.action.clear")}
          testID={clearTestID}
          onPress={props.onClear}
        />
      )}
    </View>
  );
}

function WebDateField(props: DateFieldProps) {
  const { t } = useI18n();
  const theme = useTheme();
  const [focused, setFocused] = useState<boolean>(false);
  const disabled = props.disabled === true;
  const hasError = (props.error ?? "").length > 0;
  const canClear = props.clearable === true && props.value !== "" && !disabled;

  return (
    <View className="gap-1">
      <FieldLabel label={props.label} hasError={hasError} labelAction={props.labelAction} />
      <View
        className={fieldBoxVariants({
          state: fieldBoxState({ hasError, active: focused }),
          disabled,
        })}
      >
        <input
          type="date"
          aria-label={props.label}
          data-testid={props.testID}
          value={props.value}
          min={props.minDate}
          max={props.maxDate}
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
        {canClear && (
          <IconButton
            icon={X}
            label={t("common.action.clear")}
            testID={props.testID === undefined ? undefined : `${props.testID}-clear`}
            onPress={() => {
              props.onChange("");
              props.onBlur?.();
            }}
          />
        )}
      </View>
      <FieldMessage error={hasError ? props.error : null} supporting={props.supporting} />
    </View>
  );
}

function DatePickerBody(props: {
  readonly label: string;
  readonly value: string;
  readonly displayText: string | null;
  readonly todayIso: string;
  readonly clearable: boolean;
  readonly minDate?: string | undefined;
  readonly maxDate?: string | undefined;
  readonly testID?: string | undefined;
  readonly mode: PickerMode;
  readonly viewMonth: MonthYear;
  readonly yearStart: number;
  readonly draftText: string;
  readonly draftError: string | null;
  readonly onToggleInput: () => void;
  readonly onChangeMonth: (next: MonthYear) => void;
  readonly onOpenYears: () => void;
  readonly onShiftYears: (delta: number) => void;
  readonly onPickYear: (year: number) => void;
  readonly onCloseYears: () => void;
  readonly onChangeDraft: (text: string) => void;
  readonly onConfirmManual: () => void;
  readonly onPick: (iso: string) => void;
  readonly onClose: () => void;
}) {
  const { local } = useI18n();
  return (
    <>
      <PickerHeader
        label={props.label}
        selectedText={props.displayText ?? local(COPY.selectDate)}
        mode={props.mode}
        testID={props.testID}
        onToggleInput={props.onToggleInput}
      />
      {props.mode === "calendar" && (
        <CalendarPanel
          viewMonth={props.viewMonth}
          selectedIso={Str.trim(props.value)}
          todayIso={props.todayIso}
          minDate={props.minDate}
          maxDate={props.maxDate}
          testID={props.testID}
          onChangeMonth={props.onChangeMonth}
          onOpenYears={props.onOpenYears}
          onPick={props.onPick}
        />
      )}
      {props.mode === "year" && (
        <YearPanel
          yearStart={props.yearStart}
          currentYear={props.viewMonth.year}
          testID={props.testID}
          onShiftYears={props.onShiftYears}
          onPickYear={props.onPickYear}
          onCloseYears={props.onCloseYears}
        />
      )}
      {props.mode === "input" ? (
        <ManualDatePanel
          label={props.label}
          draftText={props.draftText}
          draftError={props.draftError}
          testID={props.testID}
          onChangeDraft={props.onChangeDraft}
          onCancel={props.onClose}
          onConfirm={props.onConfirmManual}
        />
      ) : (
        <DatePickerFooter
          todayDisabled={isDateOutOfRange({
            iso: props.todayIso,
            minDate: props.minDate,
            maxDate: props.maxDate,
          })}
          showClear={props.clearable && props.value !== ""}
          testID={props.testID}
          onToday={() => props.onPick(props.todayIso)}
          onClear={() => props.onPick("")}
          onClose={props.onClose}
        />
      )}
    </>
  );
}

function PickerHeader(props: {
  readonly label: string;
  readonly selectedText: string;
  readonly mode: PickerMode;
  readonly testID?: string | undefined;
  readonly onToggleInput: () => void;
}) {
  const { local } = useI18n();
  const isInput = props.mode === "input";
  return (
    <View className="flex-row items-center justify-between gap-2 border-b border-outline-variant pb-3">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text variant="labelMedium" color="onSurfaceVariant" numberOfLines={1}>
          {props.label}
        </Text>
        <Text variant="headlineSmall" numeric numberOfLines={1}>
          {props.selectedText}
        </Text>
      </View>
      <IconButton
        icon={isInput ? Calendar : Pencil}
        label={local(isInput ? COPY.switchToCalendar : COPY.switchToInput)}
        testID={props.testID === undefined ? undefined : `${props.testID}-toggle-mode`}
        onPress={props.onToggleInput}
      />
    </View>
  );
}

function CalendarPanel(props: {
  readonly viewMonth: MonthYear;
  readonly selectedIso: string;
  readonly todayIso: string;
  readonly minDate?: string | undefined;
  readonly maxDate?: string | undefined;
  readonly testID?: string | undefined;
  readonly onChangeMonth: (next: MonthYear) => void;
  readonly onOpenYears: () => void;
  readonly onPick: (iso: string) => void;
}) {
  const { locale, local } = useI18n();
  const weeks = monthWeeks(props.viewMonth);
  const headers = weekdayHeaders(locale);
  const monthLabel = formatMonth(locale, {
    year: props.viewMonth.year,
    month: props.viewMonth.month,
    day: 1,
  });

  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between gap-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={local(COPY.chooseYear)}
          testID={props.testID === undefined ? undefined : `${props.testID}-year-toggle`}
          onPress={props.onOpenYears}
          className="min-h-12 flex-row items-center gap-1 rounded-control px-2"
        >
          <Text variant="titleMedium">{monthLabel}</Text>
          <Icon icon={ChevronDown} size={18} />
        </Pressable>
        <View className="flex-row items-center">
          <IconButton
            icon={ChevronLeft}
            label={local(COPY.prevMonth)}
            testID={props.testID === undefined ? undefined : `${props.testID}-prev-month`}
            onPress={() => props.onChangeMonth(shiftMonth({ view: props.viewMonth, delta: -1 }))}
          />
          <IconButton
            icon={ChevronRight}
            label={local(COPY.nextMonth)}
            testID={props.testID === undefined ? undefined : `${props.testID}-next-month`}
            onPress={() => props.onChangeMonth(shiftMonth({ view: props.viewMonth, delta: 1 }))}
          />
        </View>
      </View>

      <View className="flex-row">
        {Arr.map(headers, (header) => (
          <View key={header.key} className="flex-1 items-center py-1">
            <Text variant="labelMedium" color="onSurfaceVariant">
              {header.label}
            </Text>
          </View>
        ))}
      </View>

      <View className="gap-0.5">
        {Arr.map(weeks, (week) => (
          <View key={week[0]?.iso ?? "week"} className="flex-row gap-0.5">
            {Arr.map(week, (cell) => (
              <DayCell
                key={cell.iso}
                cell={cell}
                selected={cell.inMonth && cell.iso === props.selectedIso}
                isToday={cell.inMonth && cell.iso === props.todayIso}
                disabled={isDateOutOfRange({
                  iso: cell.iso,
                  minDate: props.minDate,
                  maxDate: props.maxDate,
                })}
                testID={
                  props.testID !== undefined && cell.inMonth
                    ? `${props.testID}-day-${cell.iso}`
                    : undefined
                }
                onPick={props.onPick}
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

function DayCell(props: {
  readonly cell: CalendarCell;
  readonly selected: boolean;
  readonly isToday: boolean;
  readonly disabled: boolean;
  readonly testID?: string | undefined;
  readonly onPick: (iso: string) => void;
}) {
  const { locale } = useI18n();
  if (!props.cell.inMonth) {
    return <View className="min-h-12 flex-1" />;
  }
  const dayLabel = formatDate({ locale, date: props.cell.iso });
  let textColor: "onPrimary" | "primary" | "onSurface" = "onSurface";
  if (props.selected) textColor = "onPrimary";
  else if (props.isToday) textColor = "primary";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={dayLabel}
      accessibilityState={{ selected: props.selected, disabled: props.disabled }}
      testID={props.testID}
      disabled={props.disabled}
      onPress={() => props.onPick(props.cell.iso)}
      className={cn(
        "min-h-12 flex-1 items-center justify-center rounded-control",
        props.selected && "bg-primary",
        !props.selected && props.isToday && "border border-primary",
        props.disabled && "opacity-35",
      )}
    >
      <Text variant="labelLarge" numeric color={textColor}>
        {String(props.cell.day)}
      </Text>
    </Pressable>
  );
}

function YearPanel(props: {
  readonly yearStart: number;
  readonly currentYear: number;
  readonly testID?: string | undefined;
  readonly onShiftYears: (delta: number) => void;
  readonly onPickYear: (year: number) => void;
  readonly onCloseYears: () => void;
}) {
  const { local } = useI18n();
  const rows = yearPage(props.yearStart);
  const rangeLabel = `${props.yearStart}–${props.yearStart + 11}`;

  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between gap-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={local(COPY.switchToCalendar)}
          onPress={props.onCloseYears}
          className="min-h-12 flex-row items-center gap-1 rounded-control px-2"
        >
          <Text variant="titleMedium" numeric>
            {rangeLabel}
          </Text>
          <Icon icon={ChevronUp} size={18} />
        </Pressable>
        <View className="flex-row items-center">
          <IconButton
            icon={ChevronLeft}
            label={local(COPY.prevYears)}
            onPress={() => props.onShiftYears(-12)}
          />
          <IconButton
            icon={ChevronRight}
            label={local(COPY.nextYears)}
            onPress={() => props.onShiftYears(12)}
          />
        </View>
      </View>

      <View className="gap-2">
        {Arr.map(rows, (row) => (
          <View key={String(row[0] ?? 0)} className="flex-row gap-2">
            {Arr.map(row, (year) => {
              const selected = year === props.currentYear;
              return (
                <Pressable
                  key={year}
                  accessibilityRole="button"
                  accessibilityLabel={String(year)}
                  accessibilityState={{ selected }}
                  testID={props.testID === undefined ? undefined : `${props.testID}-year-${year}`}
                  onPress={() => props.onPickYear(year)}
                  className={cn(
                    "min-h-12 flex-1 items-center justify-center rounded-control border",
                    selected
                      ? "border-primary bg-primary"
                      : "border-outline-variant bg-transparent",
                  )}
                >
                  <Text variant="labelLarge" numeric color={selected ? "onPrimary" : "onSurface"}>
                    {String(year)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

function ManualDatePanel(props: {
  readonly label: string;
  readonly draftText: string;
  readonly draftError: string | null;
  readonly testID?: string | undefined;
  readonly onChangeDraft: (text: string) => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <View className="gap-3">
      <TextField
        label={props.label}
        placeholder="YYYY-MM-DD"
        value={props.draftText}
        onChangeText={props.onChangeDraft}
        error={props.draftError}
        keyboardType="numbers-and-punctuation"
        autoCapitalize="none"
        autoCorrect={false}
        testID={props.testID === undefined ? undefined : `${props.testID}-manual-input`}
      />
      <View className="flex-row justify-end gap-2">
        <Button kind="text" label={t("common.action.cancel")} onPress={props.onCancel} />
        <Button
          kind="filled"
          label={t("common.action.ok")}
          testID={props.testID === undefined ? undefined : `${props.testID}-manual-confirm`}
          onPress={props.onConfirm}
        />
      </View>
    </View>
  );
}

function DatePickerFooter(props: {
  readonly todayDisabled: boolean;
  readonly showClear: boolean;
  readonly testID?: string | undefined;
  readonly onToday: () => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <View className="flex-row items-center justify-between gap-2 pt-1">
      <View className="flex-row items-center gap-1">
        <Button
          kind="text"
          label={t("common.time.today")}
          disabled={props.todayDisabled}
          testID={props.testID === undefined ? undefined : `${props.testID}-today`}
          onPress={props.onToday}
        />
        {props.showClear && (
          <Button
            kind="text"
            label={t("common.action.clear")}
            testID={props.testID === undefined ? undefined : `${props.testID}-picker-clear`}
            onPress={props.onClear}
          />
        )}
      </View>
      <Button kind="text" label={t("common.action.close")} onPress={props.onClose} />
    </View>
  );
}

function validateManualDate(params: {
  readonly raw: string;
  readonly clearable: boolean;
  readonly minDate?: string | undefined;
  readonly maxDate?: string | undefined;
}):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: "invalid" | "range" } {
  const trimmed = Str.trim(params.raw);
  if (trimmed === "") {
    return params.clearable ? { ok: true, value: "" } : { ok: false, reason: "invalid" };
  }
  if (parseIsoDate(trimmed) === undefined) return { ok: false, reason: "invalid" };
  if (isDateOutOfRange({ iso: trimmed, minDate: params.minDate, maxDate: params.maxDate })) {
    return { ok: false, reason: "range" };
  }
  return { ok: true, value: trimmed };
}
