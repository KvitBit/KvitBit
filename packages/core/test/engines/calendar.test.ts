import { describe, expect, test } from "bun:test";
import { IsoDate } from "@kvitbit/domain/contract";
import {
  addDays,
  addDaysWithinRange,
  addMonths,
  addMonthsWithinRange,
  compareDates,
  daysBetween,
  daysInMonth,
  formatIsoDate,
  fromEpochDay,
  isCalendarDate,
  isInIsoRange,
  MAX_ISO_DATE,
  parseIsoDate,
  pragueDate,
  pragueStartOfDay,
  toEpochDay,
} from "../../src/engines/calendar";

const date = IsoDate.make;

describe("Gregorian calendar dates", () => {
  test("February follows the century and four-century leap-year rules", () => {
    expect(daysInMonth(1900, 2)).toBe(28);
    expect(daysInMonth(2)(2000)).toBe(29);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2100, 2)).toBe(28);
  });

  test("parse and format preserve padded years and leap days", () => {
    const parts = { year: 4, month: 2, day: 29 };
    expect(parseIsoDate("0004-02-29")).toEqual(parts);
    expect(formatIsoDate(parts)).toBe(date("0004-02-29"));
  });

  test.each(["1900-02-29", "2024-02-30", "2024-00-01", "2024-2-29", "10000-01-01"])(
    "rejects %s as a calendar date",
    (invalid) => {
      expect(isCalendarDate(invalid)).toBe(false);
      expect(() => parseIsoDate(invalid)).toThrow();
    },
  );

  test("the ISO range check only checks the format of a computed date", () => {
    expect(isInIsoRange("2024-02-30")).toBe(true);
    expect(isInIsoRange("+010000-01-01")).toBe(false);
    expect(isCalendarDate("2024-02-29")).toBe(true);
  });

  test("epoch days are signed and counted from UTC midnight", () => {
    expect(toEpochDay(date("1969-12-31"))).toBe(-1);
    expect(toEpochDay(date("1970-01-01"))).toBe(0);
    expect(fromEpochDay(-1)).toBe(date("1969-12-31"));
    expect(fromEpochDay(1)).toBe(date("1970-01-02"));
  });

  test("day arithmetic crosses leap days and DST independently of wall-clock offsets", () => {
    expect(addDays(1)(date("2024-02-28"))).toBe(date("2024-02-29"));
    expect(addDays(date("2024-03-01"), -2)).toBe(date("2024-02-28"));
    const start = date("2024-03-30");
    const end = date("2024-04-01");
    expect(addDays(start, 2)).toBe(end);
    expect(daysBetween(start, end)).toBe(2);
    expect(daysBetween(start)(end)).toBe(-2);
    expect(compareDates(start, end)).toBe(-1);
    expect(compareDates(start)(end)).toBe(1);
    expect(compareDates(end, end)).toBe(0);
  });

  test("month arithmetic clamps in both directions and crosses the year boundary", () => {
    expect(addMonths(date("2024-01-31"), 1)).toBe(date("2024-02-29"));
    expect(addMonths(-1)(date("2023-03-31"))).toBe(date("2023-02-28"));
    expect(addMonths(date("2024-12-31"), 2)).toBe(date("2025-02-28"));
  });

  test("bounded arithmetic includes the first and last ISO dates", () => {
    const minimum = date("0000-01-01");
    expect(addDaysWithinRange(date("0000-01-02"), -1)).toBe(minimum);
    expect(addDaysWithinRange(minimum, -1)).toBeNull();
    expect(addDaysWithinRange(1)(date("9999-12-30"))).toBe(MAX_ISO_DATE);
    expect(addDaysWithinRange(MAX_ISO_DATE, 1)).toBeNull();
    expect(addDaysWithinRange(minimum, Number.POSITIVE_INFINITY)).toBeNull();
    expect(addMonthsWithinRange(-1)(date("0000-02-01"))).toBe(minimum);
    expect(addMonthsWithinRange(minimum, -1)).toBeNull();
    expect(addMonthsWithinRange(date("9999-10-31"), 2)).toBe(MAX_ISO_DATE);
    expect(addMonthsWithinRange(MAX_ISO_DATE, 1)).toBeNull();
    expect(MAX_ISO_DATE).toBe(date("9999-12-31"));
  });
});

describe("Prague calendar and time", () => {
  test("local midnight precedes UTC midnight by the offset for the season", () => {
    const winterMidnight = Date.parse("2024-01-14T23:00:00Z");
    const summerMidnight = Date.parse("2024-07-14T22:00:00Z");
    expect(pragueStartOfDay(date("2024-01-15"))).toBe(winterMidnight);
    expect(pragueStartOfDay()(date("2024-07-15"))).toBe(summerMidnight);
    expect(pragueDate(summerMidnight - 1)).toBe(date("2024-07-14"));
    expect(pragueDate(summerMidnight)).toBe(date("2024-07-15"));
  });

  test("the skipped spring hour resolves to 03:00 Prague time", () => {
    expect(pragueStartOfDay(date("2024-03-31"), 2)).toBe(Date.parse("2024-03-31T01:00:00Z"));
  });

  test("the repeated fall hour resolves to its later instant", () => {
    expect(pragueStartOfDay(2)(date("2024-10-27"))).toBe(Date.parse("2024-10-27T01:00:00Z"));
  });
});
