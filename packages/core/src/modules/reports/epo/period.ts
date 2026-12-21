/** Tax periods: a month or a quarter for VAT forms, a calendar year for DPFDP7. */
import type { IsoDate, VatTaxExportPeriod } from "@kvitbit/domain/contract";
import { IsoDate as IsoDateSchema } from "@kvitbit/domain/contract";
import * as EffectString from "effect/String";
import { daysInMonth } from "../../../engines/calendar";
import type { XmlAttr } from "./xml";

export interface MonthlyEpoPeriod {
  readonly kind: "month";
  readonly year: number;
  readonly month: number;
  readonly quarter: null;
  readonly from: IsoDate;
  readonly to: IsoDate;
}

export interface QuarterlyEpoPeriod {
  readonly kind: "quarter";
  readonly year: number;
  readonly month: null;
  readonly quarter: number;
  readonly from: IsoDate;
  readonly to: IsoDate;
}

export interface YearlyEpoPeriod {
  readonly kind: "year";
  readonly year: number;
  readonly month: null;
  readonly quarter: null;
  readonly from: IsoDate;
  readonly to: IsoDate;
}

export type VatEpoPeriod = MonthlyEpoPeriod | QuarterlyEpoPeriod;
export type EpoPeriod = VatEpoPeriod | YearlyEpoPeriod;

const pad2 = (n: number) => EffectString.padStart(2, "0")(String(n));

const isoDay = (year: number, month: number, day: number): IsoDate =>
  IsoDateSchema.make(`${EffectString.padStart(4, "0")(String(year))}-${pad2(month)}-${pad2(day)}`);

const monthEnd = (year: number, month: number): IsoDate =>
  isoDay(year, month, daysInMonth(year, month));

const monthlyPeriod = (year: number, month: number): MonthlyEpoPeriod => ({
  kind: "month",
  year,
  month,
  quarter: null,
  from: isoDay(year, month, 1),
  to: monthEnd(year, month),
});

const quarterlyPeriod = (year: number, quarter: number): QuarterlyEpoPeriod => {
  const first = (quarter - 1) * 3 + 1;
  return {
    kind: "quarter",
    year,
    month: null,
    quarter,
    from: isoDay(year, first, 1),
    to: monthEnd(year, first + 2),
  };
};

export const yearlyPeriod = (year: number): YearlyEpoPeriod => ({
  kind: "year",
  year,
  month: null,
  quarter: null,
  from: isoDay(year, 1, 1),
  to: isoDay(year, 12, 31),
});

/** The period a validated query names (month, else quarter, else the whole year). */
export const periodOf = (q: {
  readonly year: number;
  readonly month?: number | undefined;
  readonly quarter?: number | undefined;
}): EpoPeriod => {
  if (q.month !== undefined) return monthlyPeriod(q.year, q.month);
  if (q.quarter !== undefined) return quarterlyPeriod(q.year, q.quarter);
  return yearlyPeriod(q.year);
};

export const vatPeriodOf = (q: {
  readonly year: number;
  readonly month?: number | undefined;
  readonly quarter?: number | undefined;
}): VatEpoPeriod =>
  q.month !== undefined ? monthlyPeriod(q.year, q.month) : quarterlyPeriod(q.year, q.quarter ?? 1);

export const toVatViewPeriod = (period: VatEpoPeriod): VatTaxExportPeriod =>
  period.kind === "month"
    ? {
        year: period.year,
        month: period.month,
        quarter: null,
        from: period.from,
        to: period.to,
      }
    : {
        year: period.year,
        month: null,
        quarter: period.quarter,
        from: period.from,
        to: period.to,
      };

/** `rok` plus `mesic` or `ctvrt` (VetaD of the VAT forms). */
export const periodAttrs = (p: EpoPeriod): ReadonlyArray<XmlAttr> => [
  ["rok", String(p.year)],
  ["mesic", p.kind === "month" ? String(p.month) : undefined],
  ["ctvrt", p.kind === "quarter" ? String(p.quarter) : undefined],
];

/** `2026-11`, `2026-Q3` or `2025`, for file names. */
export const periodLabel = (p: EpoPeriod): string => {
  if (p.kind === "month") return `${p.year}-${pad2(p.month)}`;
  if (p.kind === "quarter") return `${p.year}-Q${p.quarter}`;
  return String(p.year);
};
