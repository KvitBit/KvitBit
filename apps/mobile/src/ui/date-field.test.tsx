import { describe, expect, test } from "bun:test";
import { IsoDate } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act } from "react";
import { Platform } from "react-native";
import { clientRoot } from "../testing/client-root";
import { TestProviders } from "../testing/providers";
import { DateField, type DateFieldProps } from "./date-field";
import {
  daysInMonth,
  formatDateTrigger,
  initialMonthYear,
  isDateOutOfRange,
  mondayWeekdayIndex,
  monthWeeks,
  shiftMonth,
  toIsoDate,
  weekdayHeaders,
  yearPage,
  yearPageStart,
} from "./date-field-model";

const root = clientRoot();
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const readProps = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

const hostProp = (element: Element | null, name: string) => {
  const host = Option.getOrThrow(Option.fromNullishOr(element));
  const key = Arr.findFirst(Rec.keys(host), (k) => Str.startsWith("__reactProps$")(k));
  return Option.flatMap(key, (k) => readProps(Reflect.get(host, k))).pipe(
    Option.map((props) => props[name]),
    Option.getOrThrow,
  );
};

const query = (selector: string) => root.container().querySelector(selector);
const call = (element: Element | null, handler: string, ...args: ReadonlyArray<unknown>) =>
  act(() => {
    const fn = Option.some(hostProp(element, handler)).pipe(
      Option.filter(Predicate.isFunction),
      Option.getOrThrow,
    );
    Reflect.apply(fn, undefined, args);
  });

const renderDateField = (
  props: Partial<DateFieldProps> & Pick<DateFieldProps, "value" | "onChange">,
  locale: "en" | "cs" = "en",
) =>
  root.render(
    <TestProviders locale={locale}>
      <DateField label="Payment date" testID="pay-date" {...props} />
    </TestProviders>,
  );

describe("date-field-model", () => {
  test("computes leap-year month lengths and Monday-first weekday indices", () => {
    expect(daysInMonth({ year: 2024, month: 2 })).toBe(29);
    expect(daysInMonth({ year: 2026, month: 2 })).toBe(28);
    expect(mondayWeekdayIndex({ year: 2026, month: 1, day: 5 })).toBe(0); // Monday
    expect(mondayWeekdayIndex({ year: 2026, month: 1, day: 11 })).toBe(6); // Sunday
    expect(mondayWeekdayIndex({ year: 2026, month: 12, day: 15 })).toBe(1); // Tuesday
  });

  test("shifts months across year boundaries and builds 7-column calendar grids", () => {
    expect(shiftMonth({ view: { year: 2026, month: 1 }, delta: -1 })).toEqual({
      year: 2025,
      month: 12,
    });
    expect(shiftMonth({ view: { year: 2026, month: 12 }, delta: 1 })).toEqual({
      year: 2027,
      month: 1,
    });

    const weeks = monthWeeks({ year: 2026, month: 12 });
    expect(weeks.length).toBe(5);
    for (const week of weeks) {
      expect(week).toHaveLength(7);
    }
    const inMonthDays = Arr.filter(Arr.flatten(weeks), (cell) => cell.inMonth);
    expect(inMonthDays).toHaveLength(31);
    expect(inMonthDays[0]?.iso).toBe(toIsoDate({ year: 2026, month: 12, day: 1 }));
    expect(inMonthDays[30]?.iso).toBe(toIsoDate({ year: 2026, month: 12, day: 31 }));
  });

  test("formats localized trigger text and enforces inclusive min/max bounds", () => {
    expect(formatDateTrigger({ value: "2026-12-15", locale: "en" })).toBe("15 Dec 2026");
    expect(formatDateTrigger({ value: "2026-12-15", locale: "cs" })).toBe("15. 12. 2026");
    expect(formatDateTrigger({ value: "", locale: "en" })).toBeNull();
    expect(formatDateTrigger({ value: "bad-date", locale: "en" })).toBe("bad-date");
    expect(weekdayHeaders("en")).toHaveLength(7);
    expect(weekdayHeaders("cs")).toHaveLength(7);
    expect(yearPage(yearPageStart(2026))).toHaveLength(4);
    expect(initialMonthYear({ value: "2025-07-04", today: IsoDate.make("2026-12-18") })).toEqual({
      year: 2025,
      month: 7,
    });
    expect(initialMonthYear({ value: "", today: IsoDate.make("2026-12-18") })).toEqual({
      year: 2026,
      month: 12,
    });
    expect(isDateOutOfRange({ iso: "2026-12-10", minDate: "2026-12-15" })).toBe(true);
    expect(isDateOutOfRange({ iso: "2026-12-15", minDate: "2026-12-15" })).toBe(false);
    expect(isDateOutOfRange({ iso: "2026-12-20", maxDate: "2026-12-15" })).toBe(true);
  });
});

describe("DateField interaction", () => {
  test("displays localized date, opens calendar modal, navigates months and years, and picks a date", async () => {
    const picked: string[] = [];
    let blurs = 0;
    await renderDateField({
      value: "2026-12-15",
      onChange: (next) => picked.push(next),
      onBlur: () => {
        blurs++;
      },
    });

    expect(query('[testid="pay-date"]')?.textContent).toBe("15 Dec 2026");
    expect(hostProp(query("Modal"), "visible")).toBe(false);

    await call(query('[testid="pay-date"]'), "onPress");
    expect(hostProp(query("Modal"), "visible")).toBe(true);
    expect(query('[testid="pay-date-day-2026-12-20"]')).not.toBeNull();

    // Navigate to next month (Jan 2027) and pick a day.
    await call(query('[testid="pay-date-next-month"]'), "onPress");
    expect(query('[testid="pay-date-day-2027-01-10"]')).not.toBeNull();
    await call(query('[testid="pay-date-day-2027-01-10"]'), "onPress");

    expect(picked).toEqual(["2027-01-10"]);
    expect(blurs).toBe(1);
    expect(hostProp(query("Modal"), "visible")).toBe(false);

    // Jump years via the year selector.
    await call(query('[testid="pay-date"]'), "onPress");
    await call(query('[testid="pay-date-year-toggle"]'), "onPress");
    await call(query('[testid="pay-date-year-2024"]'), "onPress");
    expect(query('[testid="pay-date-day-2024-12-05"]')).not.toBeNull();
    await call(query('[testid="pay-date-day-2024-12-05"]'), "onPress");
    expect(picked).toEqual(["2027-01-10", "2024-12-05"]);

    // Picking the already-selected date closes the picker without firing onChange or onBlur.
    await call(query('[testid="pay-date"]'), "onPress");
    expect(hostProp(query("Modal"), "visible")).toBe(true);
    await call(query('[testid="pay-date-day-2026-12-15"]'), "onPress");
    expect(picked).toEqual(["2027-01-10", "2024-12-05"]);
    expect(blurs).toBe(2);
    expect(hostProp(query("Modal"), "visible")).toBe(false);

    await root.render(null);
  });

  test("inline mode renders no Modal, supports manual entry validation, and clearable clears value", async () => {
    const picked: string[] = [];
    await renderDateField({
      value: "2026-12-15",
      inline: true,
      clearable: true,
      onChange: (next) => picked.push(next),
    });

    expect(query("Modal")).toBeNull();
    await call(query('[testid="pay-date-clear"]'), "onPress");
    expect(picked).toEqual([""]);

    // Open inline picker and switch to manual entry mode.
    await call(query('[testid="pay-date"]'), "onPress");
    await call(query('[testid="pay-date-toggle-mode"]'), "onPress");
    await call(query('[testid="pay-date-manual-input"]'), "onChangeText", "not-a-date");
    await call(query('[testid="pay-date-manual-confirm"]'), "onPress");
    expect(root.container().textContent).toContain("Use YYYY-MM-DD date format.");
    expect(picked).toEqual([""]);

    await call(query('[testid="pay-date-manual-input"]'), "onChangeText", "2026-06-01");
    await call(query('[testid="pay-date-manual-confirm"]'), "onPress");
    expect(picked).toEqual(["", "2026-06-01"]);

    await root.render(null);
  });

  test("formats dates in Czech locale and respects disabled state", async () => {
    await renderDateField(
      {
        value: "2026-12-15",
        disabled: true,
        onChange: () => undefined,
      },
      "cs",
    );

    expect(query('[testid="pay-date"]')?.textContent).toBe("15. 12. 2026");
    expect(hostProp(query('[testid="pay-date"]'), "disabled")).toBe(true);
    await root.render(null);
  });

  test("enforces minDate/maxDate in manual entry and supports Today and picker Clear actions", async () => {
    const picked: string[] = [];
    await renderDateField({
      value: "2025-12-15",
      clearable: true,
      minDate: "2025-01-01",
      maxDate: "2026-12-31",
      onChange: (next) => picked.push(next),
    });

    await call(query('[testid="pay-date"]'), "onPress");
    await call(query('[testid="pay-date-prev-month"]'), "onPress");
    expect(query('[testid="pay-date-day-2025-11-15"]')).not.toBeNull();

    // Out-of-range manual entry shows range error and does not commit.
    await call(query('[testid="pay-date-toggle-mode"]'), "onPress");
    await call(query('[testid="pay-date-manual-input"]'), "onChangeText", "2027-01-05");
    await call(query('[testid="pay-date-manual-confirm"]'), "onPress");
    expect(root.container().textContent).toContain("Date is outside the allowed range.");
    expect(picked).toEqual([]);

    // Switch back to calendar, clear from picker footer, then pick Today.
    await call(query('[testid="pay-date-toggle-mode"]'), "onPress");
    await call(query('[testid="pay-date-picker-clear"]'), "onPress");
    expect(picked).toEqual([""]);

    await call(query('[testid="pay-date"]'), "onPress");
    await call(query('[testid="pay-date-today"]'), "onPress");
    expect(picked).toHaveLength(2);
    expect(picked[1]).toMatch(ISO_DATE_RE);
    await root.render(null);
  });

  test("renders native HTML date input with clear button on web", async () => {
    const previousOs = Platform.OS;
    Object.assign(Platform, { OS: "web" });
    try {
      const picked: string[] = [];
      let blurs = 0;
      await renderDateField({
        value: "2026-12-15",
        clearable: true,
        minDate: "2026-01-01",
        maxDate: "2026-12-31",
        onChange: (next) => picked.push(next),
        onBlur: () => {
          blurs++;
        },
      });
      const input = query('input[data-testid="pay-date"]');
      expect(input).not.toBeNull();
      expect(input?.getAttribute("type")).toBe("date");
      await call(input, "onFocus");
      await call(input, "onChange", { target: { value: "2026-12-20" } });
      await call(input, "onBlur");
      await call(query('[testid="pay-date-clear"]'), "onPress");
      expect(picked).toEqual(["2026-12-20", ""]);
      expect(blurs).toBe(2);
      await root.render(null);
    } finally {
      Object.assign(Platform, { OS: previousOs });
    }
  });
});
