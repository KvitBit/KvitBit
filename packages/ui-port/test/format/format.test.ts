import { describe, expect, test } from "bun:test";
import { LOCALES, type Localized } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import {
  formatCompactMoney,
  formatDate,
  formatDateRange,
  formatDateTime,
  formatInstantDate,
  formatMoney,
  formatMonth,
  formatMonthShort,
  formatNumber,
  formatPercent,
  formatQuantity,
  formatVatRate,
  moneyDisplay,
  parseIsoDate,
} from "../../src/format";
import { INTL_TAG } from "../../src/i18n";

const AFTER_LEADING_DAY = /\D.*$/su;
const NBSP = " ";
const spaces = (s: string) => Fn.pipe(s, Str.replace(/[  ]/g, " "));

describe("money", () => {
  test("cs: NBSP grouping, comma decimals, Kč suffix", () => {
    expect(formatMoney("cs", { amount: "1234.5", currency: "CZK" })).toBe(
      `1${NBSP}234,50${NBSP}Kč`,
    );
    expect(formatMoney("cs", { amount: "12345.50", currency: "CZK" })).toBe(
      `12${NBSP}345,50${NBSP}Kč`,
    );
    expect(spaces(formatMoney("cs", { amount: "-1234.5", currency: "EUR" }))).toBe("-1 234,50 €");
  });

  test("en: currency code or symbol prefix, comma grouping", () => {
    expect(spaces(formatMoney("en", { amount: "1234.5", currency: "CZK" }))).toBe("CZK 1,234.50");
    expect(formatMoney("en", { amount: "1234.5", currency: "EUR" })).toBe("€1,234.50");
  });

  test("accepts BigDecimal without float loss and never prints -0", () => {
    const amount = BigDecimal.fromStringUnsafe("12345678901234567.25");
    expect(spaces(formatMoney("cs", { amount, currency: "CZK" }))).toBe(
      "12 345 678 901 234 567,25 Kč",
    );
    expect(spaces(formatMoney("cs", { amount: "-0.00", currency: "CZK" }))).toBe("0,00 Kč");
  });

  test("zero-decimal currencies and signed deltas", () => {
    expect(spaces(formatMoney("en", { amount: "1500", currency: "JPY" }))).toBe("JP¥1,500");
    expect(spaces(formatMoney("cs", { amount: "12.5", currency: "CZK" }, { signed: true }))).toBe(
      "+12,50 Kč",
    );
  });

  test("moneyDisplay has the MoneyVM shape with tabular figures", () => {
    expect(moneyDisplay("cs", { amount: "-5", currency: "czk" })).toEqual({
      text: `-5,00${NBSP}Kč`,
      sign: "negative",
      tabular: true,
      currency: "CZK",
    });
    expect(moneyDisplay("en", { amount: 0, currency: "EUR" }).sign).toBe("zero");
  });

  test("exact digits for exponent input, numbers and huge values (no float path)", () => {
    expect(spaces(formatMoney("cs", { amount: "1.5e3", currency: "CZK" }))).toBe("1 500,00 Kč");
    expect(spaces(formatMoney("en", { amount: "99999999999999999.99", currency: "EUR" }))).toBe(
      "€99,999,999,999,999,999.99",
    );
    expect(formatNumber({ locale: "en", value: "1e-7", maxFractionDigits: 7 })).toBe("0.0000001");
    expect(formatNumber({ locale: "en", value: 1e21 })).toBe("1,000,000,000,000,000,000,000");
  });

  test("display rounding is half away from zero with carry", () => {
    expect(spaces(formatMoney("cs", { amount: "9.995", currency: "CZK" }))).toBe("10,00 Kč");
    expect(spaces(formatMoney("cs", { amount: "-0.004", currency: "CZK" }))).toBe("0,00 Kč");
    expect(spaces(formatMoney("cs", { amount: "-0.004", currency: "CZK" }, { signed: true }))).toBe(
      "0,00 Kč",
    );
    expect(moneyDisplay("cs", { amount: "-0.004", currency: "CZK" }, { signed: true }).sign).toBe(
      "zero",
    );
    expect(spaces(formatMoney("cs", { amount: "-12.5", currency: "CZK" }, { signed: true }))).toBe(
      "-12,50 Kč",
    );
    expect(spaces(formatMoney("en", { amount: "999.5", currency: "JPY" }))).toBe("JP¥1,000");
  });

  test("rejects non-decimal input", () => {
    expect(() => formatMoney("cs", { amount: "abc", currency: "CZK" })).toThrow(RangeError);
    expect(() => formatMoney("cs", { amount: Number.NaN, currency: "CZK" })).toThrow(RangeError);
  });
});

describe("numbers, quantities, percent", () => {
  test("numbers and quantities", () => {
    expect(formatNumber({ locale: "cs", value: "1234.5" })).toBe(`1${NBSP}234,5`);
    expect(formatNumber({ locale: "en", value: 1234.5 })).toBe("1,234.5");
    expect(formatQuantity({ locale: "cs", value: "1.5", unit: "h" })).toBe(`1,5${NBSP}h`);
    expect(formatQuantity({ locale: "en", value: "2.12345" })).toBe("2.1235");
  });

  test("percent and VAT rates", () => {
    expect(formatPercent("cs", 21)).toBe(`21${NBSP}%`);
    expect(formatPercent("en", 21)).toBe("21%");
    expect(formatVatRate("cs", 12)).toBe(`12${NBSP}%`);
    expect(formatPercent("cs", "12.5")).toBe(`12,5${NBSP}%`);
    expect(formatPercent("12.5")("cs")).toBe(`12,5${NBSP}%`);
  });

  test("percent spacing for every locale, data-first and data-last", () => {
    const expected: Localized<string> = {
      cs: `12,5${NBSP}%`,
      en: "12.5%",
      pl: "12,5%",
      sk: `12,5${NBSP}%`,
      uk: `12,5${NBSP}%`,
      vi: "12,5%",
    };
    for (const locale of LOCALES) {
      expect(formatPercent(locale, "12.5")).toBe(expected[locale]);
      expect(formatPercent("12.5")(locale)).toBe(expected[locale]);
      expect(formatPercent("12.5", { maxFractionDigits: 0 })(locale)).toBe(
        Str.replace("12,5", "13")(Str.replace("12.5", "13")(expected[locale])),
      );
      expect(formatVatRate(locale, 21)).toBe(
        Str.replace("12,5", "21")(Str.replace("12.5", "21")(expected[locale])),
      );
    }
  });
});

describe("dates", () => {
  test("calendar dates per locale", () => {
    expect(spaces(formatDate({ locale: "cs", date: "2026-11-23" }))).toBe("23. 11. 2026");
    expect(formatDate({ locale: "en", date: "2026-11-23" })).toBe("23 Nov 2026");
    expect(formatDate({ locale: "en", date: "2026-11-23", style: "numeric" })).toBe("23/11/2026");
    expect(spaces(formatDate({ locale: "cs", date: "2026-11-23", style: "long" }))).toBe(
      "23. listopadu 2026",
    );
  });

  test("dates never shift by time zone", () => {
    expect(spaces(formatDate({ locale: "cs", date: "2026-01-01" }))).toBe("1. 1. 2026");
    expect(spaces(formatDate({ locale: "cs", date: { year: 2026, month: 12, day: 31 } }))).toBe(
      "31. 12. 2026",
    );
  });

  test("timestamps in Europe/Prague", () => {
    expect(spaces(formatDateTime({ locale: "cs", instant: "2026-11-23T13:05:00Z" }))).toBe(
      "23. 11. 2026 14:05",
    );
    expect(formatDateTime({ locale: "en", instant: "2026-07-01T22:30:00Z" })).toBe(
      "2 Jul 2026, 00:30",
    );
    const local = DateTime.makeZoned("2026-07-01T12:30:00", {
      timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      adjustForTimeZone: true,
    }).pipe(Option.getOrThrow, DateTime.toDateUtc);
    expect(formatDateTime({ locale: "en", instant: "2026-07-01T12:30:00" })).toBe(
      formatDateTime({ locale: "en", instant: local }),
    );
  });

  test("ranges", () => {
    expect(formatDateRange("cs", "2026-11-01", "2026-11-30")).toBe("1.–30. 11. 2026");
    expect(formatDateRange("cs", "2026-10-01", "2026-11-23")).toBe("1. 10. – 23. 11. 2026");
    expect(spaces(formatDateRange("cs", "2025-12-01", "2026-01-31"))).toBe(
      "1. 12. 2025 – 31. 1. 2026",
    );
    expect(formatDateRange("en", "2026-11-01", "2026-11-30")).toBe("1–30 Nov 2026");
    expect(formatDateRange("en", "2026-10-01", "2026-11-23")).toBe("1 Oct – 23 Nov 2026");
    expect(formatDateRange("en", "2025-12-01", "2026-01-31")).toBe("1 Dec 2025 – 31 Jan 2026");
    expect(formatDateRange("en", "2026-11-23", "2026-11-23")).toBe("23 Nov 2026");
  });

  const dayWidth = (s: string): number => Str.length(Str.replace(AFTER_LEADING_DAY, "")(s));

  test("ranges assume day-month-year order and match the end date's day width", () => {
    for (const locale of LOCALES) {
      const parts = new Intl.DateTimeFormat(INTL_TAG[locale], {
        day: "numeric",
        month: locale === "en" ? "short" : "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).formatToParts(Date.UTC(2026, 10, 5));
      const order = Arr.filter(
        Arr.map(parts, (p) => p.type),
        (type) => type !== "literal",
      );
      expect({ locale, order }).toEqual({ locale, order: ["day", "month", "year"] });
      const end = formatDate({ locale, date: "2026-11-05" });
      const range = formatDateRange(locale, "2026-11-01", "2026-11-05");
      expect({ locale, width: dayWidth(range) }).toEqual({ locale, width: dayWidth(end) });
    }
    expect(formatDateRange("uk", "2026-11-01", "2026-11-05")).toBe("01–05.11.2026");
  });

  test("default dates, times and ranges for every locale", () => {
    const expected: Localized<ReadonlyArray<string>> = {
      cs: [
        "23. 11. 2026",
        "23. 11. 2026 14:05",
        "1.–30. 11. 2026",
        "1. 10. – 23. 11. 2026",
        "1. 12. 2025 – 31. 1. 2026",
      ],
      en: [
        "23 Nov 2026",
        "23 Nov 2026, 14:05",
        "1–30 Nov 2026",
        "1 Oct – 23 Nov 2026",
        "1 Dec 2025 – 31 Jan 2026",
      ],
      pl: [
        "23.11.2026",
        "23.11.2026, 14:05",
        "1–30.11.2026",
        "1.10 – 23.11.2026",
        "1.12.2025 – 31.01.2026",
      ],
      sk: [
        "23. 11. 2026",
        "23. 11. 2026 14:05",
        "1.–30. 11. 2026",
        "1. 10. – 23. 11. 2026",
        "1. 12. 2025 – 31. 1. 2026",
      ],
      uk: [
        "23.11.2026",
        "23.11.2026, 14:05",
        "01–30.11.2026",
        "01.10 – 23.11.2026",
        "01.12.2025 – 31.01.2026",
      ],
      vi: [
        "23/11/2026",
        "23/11/2026 14:05",
        "1–30/11/2026",
        "1/10 – 23/11/2026",
        "1/12/2025 – 31/1/2026",
      ],
    };
    for (const locale of LOCALES) {
      expect(
        Arr.map(
          [
            formatDate({ locale, date: "2026-11-23" }),
            formatDateTime({ locale, instant: "2026-11-23T13:05:00Z" }),
            formatDateRange(locale, "2026-11-01", "2026-11-30"),
            formatDateRange(locale, "2026-10-01", "2026-11-23"),
            formatDateRange("2025-12-01", "2026-01-31")(locale),
          ],
          spaces,
        ),
      ).toEqual([...expected[locale]]);
      expect(formatDateRange(locale, "2026-11-23", "2026-11-23")).toBe(
        formatDate({ locale, date: "2026-11-23" }),
      );
      expect(formatInstantDate({ locale, instant: "2026-11-23T13:05:00Z" })).toBe(
        formatDate({ locale, date: "2026-11-23" }),
      );
    }
    // 23:30 UTC crosses midnight into the next day in Europe/Prague (UTC+1 in winter).
    expect(formatInstantDate({ locale: "en", instant: "2026-12-18T23:30:00Z" })).toBe(
      "19 Dec 2026",
    );
    expect(spaces(formatInstantDate({ locale: "cs", instant: "2026-12-18T23:30:00Z" }))).toBe(
      "19. 12. 2026",
    );
  });

  test("months for report buckets and short chart labels", () => {
    expect(formatMonth("cs", "2026-11")).toBe("listopad 2026");
    expect(formatMonth("en", "2026-11-05")).toBe("November 2026");
    expect(formatMonthShort("cs", "2026-06")).toBe("čvn");
    expect(formatMonthShort("cs", "2026-07")).toBe("čvc");
    expect(formatMonthShort("en", "2026-11")).toBe("Nov");
  });

  test("compact money for chart scales and narrow readouts", () => {
    expect(spaces(formatCompactMoney("en", { amount: "180000", currency: "CZK" }))).toBe(
      "CZK 180k",
    );
    expect(
      spaces(formatCompactMoney("en", { amount: "180000", currency: "CZK" }, { signed: true })),
    ).toBe("+CZK 180k");
    expect(
      spaces(formatCompactMoney("en", { amount: "-55000", currency: "CZK" }, { signed: true })),
    ).toBe("-CZK 55k");
    expect(
      spaces(formatCompactMoney("en", { amount: "0", currency: "CZK" }, { signed: true })),
    ).toBe("CZK 0");
    expect(spaces(formatCompactMoney("cs", { amount: "180000", currency: "CZK" }))).toBe(
      "180 tis. Kč",
    );
    expect(
      spaces(formatCompactMoney("cs", { amount: "-55000", currency: "CZK" }, { signed: true })),
    ).toBe("-55 tis. Kč");
  });

  test("ISO parsing rejects impossible days", () => {
    expect(parseIsoDate("2026-02-30")).toBeUndefined();
    expect(parseIsoDate("2028-02-29")).toEqual({ year: 2028, month: 2, day: 29 });
    expect(parseIsoDate("23.11.2026")).toBeUndefined();
    expect(() => formatDate({ locale: "cs", date: "2026-13-01" })).toThrow(RangeError);
    expect(() => formatInstantDate({ locale: "en", instant: "" })).toThrow(RangeError);
    expect(() => formatInstantDate({ locale: "cs", instant: "not-a-date" })).toThrow(RangeError);
  });
});
