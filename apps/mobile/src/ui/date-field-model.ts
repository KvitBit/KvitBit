import { IsoDate } from "@kvitbit/domain/contract";
import {
  BUSINESS_TIME_ZONE,
  type CalendarDate,
  formatDate,
  parseIsoDate,
} from "@kvitbit/ui-port/format";
import { INTL_TAG, type Locale } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Str from "effect/String";

export interface MonthYear {
  readonly year: number;
  readonly month: number; // 1..12
}

export interface CalendarCell {
  readonly iso: IsoDate;
  readonly day: number;
  readonly inMonth: boolean;
}

const YEAR_PAGE_SIZE = 12;
const DAYS_IN_WEEK = 7;

const pad2 = (n: number): string => Str.padStart(2, "0")(String(n));
const pad4 = (n: number): string => Str.padStart(4, "0")(String(n));

export const toIsoDate = ({ year, month, day }: CalendarDate): IsoDate =>
  IsoDate.make(`${pad4(year)}-${pad2(month)}-${pad2(day)}`);

const pragueZone = DateTime.zoneMakeNamedUnsafe(BUSINESS_TIME_ZONE);

/** Current calendar date in Europe/Prague (`YYYY-MM-DD`). */
export const todayIsoDate = (now: DateTime.Utc = DateTime.nowUnsafe()): IsoDate =>
  IsoDate.make(DateTime.formatIsoDate(DateTime.makeZonedUnsafe(now, { timeZone: pragueZone })));

export const initialMonthYear = ({
  value,
  today,
}: {
  readonly value: string;
  readonly today: IsoDate;
}): MonthYear => {
  const parsed = parseIsoDate(Str.trim(value)) ?? parseIsoDate(today);
  if (parsed !== undefined) return { year: parsed.year, month: parsed.month };
  return { year: 2026, month: 1 };
};

export const shiftMonth = ({
  view,
  delta,
}: {
  readonly view: MonthYear;
  readonly delta: number;
}): MonthYear => {
  const zeroBased = view.year * 12 + (view.month - 1) + delta;
  const nextYear = Math.floor(zeroBased / 12);
  const nextMonth = zeroBased - nextYear * 12 + 1;
  return { year: nextYear, month: nextMonth };
};

export const daysInMonth = ({ year, month }: MonthYear): number =>
  DateTime.makeUnsafe({ year, month, day: 1 }).pipe(DateTime.endOf("month"), DateTime.toPartsUtc)
    .day;

/** Monday = 0 .. Sunday = 6 (all Kvitbit locales start their week on Monday). */
export const mondayWeekdayIndex = ({ year, month, day }: CalendarDate): number => {
  const { weekDay } = DateTime.toPartsUtc(DateTime.makeUnsafe({ year, month, day }));
  return (weekDay + 6) % DAYS_IN_WEEK;
};

/** Weeks covering `view`, padded with leading/trailing out-of-month cells to 7 columns. */
export const monthWeeks = (view: MonthYear): ReadonlyArray<ReadonlyArray<CalendarCell>> => {
  const firstOffset = mondayWeekdayIndex({ year: view.year, month: view.month, day: 1 });
  const count = daysInMonth(view);
  const prev = shiftMonth({ view, delta: -1 });
  const prevCount = daysInMonth(prev);
  const next = shiftMonth({ view, delta: 1 });
  const totalSlots = Math.ceil((firstOffset + count) / DAYS_IN_WEEK) * DAYS_IN_WEEK;

  const cells: Array<CalendarCell> = [];
  for (let slot = 0; slot < totalSlots; slot++) {
    const dayIndex = slot - firstOffset + 1;
    if (dayIndex < 1) {
      const day = prevCount + dayIndex;
      cells.push({
        iso: toIsoDate({ year: prev.year, month: prev.month, day }),
        day,
        inMonth: false,
      });
    } else if (dayIndex > count) {
      const day = dayIndex - count;
      cells.push({
        iso: toIsoDate({ year: next.year, month: next.month, day }),
        day,
        inMonth: false,
      });
    } else {
      cells.push({
        iso: toIsoDate({ year: view.year, month: view.month, day: dayIndex }),
        day: dayIndex,
        inMonth: true,
      });
    }
  }
  return Arr.chunksOf(cells, DAYS_IN_WEEK);
};

// Fixed Monday..Sunday week (2026-01-05 is Monday) used to derive localized column labels.
const REFERENCE_MONDAY_MS = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-01-05T00:00:00Z"));
const DAY_MS = 86_400_000;
const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export interface WeekdayHeader {
  readonly key: (typeof WEEKDAY_KEYS)[number];
  readonly label: string;
}

const weekdayCache = new Map<Locale, ReadonlyArray<WeekdayHeader>>();

/** Localized short Monday..Sunday weekday labels for calendar column headers. */
export const weekdayHeaders = (locale: Locale): ReadonlyArray<WeekdayHeader> => {
  const cached = weekdayCache.get(locale);
  if (cached !== undefined) return cached;
  const fmt = new Intl.DateTimeFormat(INTL_TAG[locale], { weekday: "short", timeZone: "UTC" });
  const labels = Arr.map(WEEKDAY_KEYS, (key, i) => ({
    key,
    label: fmt.format(REFERENCE_MONDAY_MS + i * DAY_MS),
  }));
  weekdayCache.set(locale, labels);
  return labels;
};

export const yearPageStart = (year: number): number =>
  Math.floor(year / YEAR_PAGE_SIZE) * YEAR_PAGE_SIZE;

/** 4 rows x 3 columns of consecutive years starting at `startYear`. */
export const yearPage = (startYear: number): ReadonlyArray<ReadonlyArray<number>> =>
  Arr.chunksOf(
    Arr.makeBy(YEAR_PAGE_SIZE, (i) => startYear + i),
    3,
  );

export const isDateOutOfRange = ({
  iso,
  minDate,
  maxDate,
}: {
  readonly iso: string;
  readonly minDate?: string | undefined;
  readonly maxDate?: string | undefined;
}): boolean => {
  if (minDate !== undefined && parseIsoDate(minDate) !== undefined && iso < minDate) return true;
  if (maxDate !== undefined && parseIsoDate(maxDate) !== undefined && iso > maxDate) return true;
  return false;
};

/** Formats an ISO date for the field trigger; preserves non-empty unparsed drafts verbatim. */
export const formatDateTrigger = ({
  value,
  locale,
}: {
  readonly value: string;
  readonly locale: Locale;
}): string | null => {
  const trimmed = Str.trim(value);
  if (trimmed === "") return null;
  const parsed = parseIsoDate(trimmed);
  return parsed === undefined ? trimmed : formatDate({ locale, date: parsed });
};
