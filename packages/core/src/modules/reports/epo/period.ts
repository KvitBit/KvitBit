/** Tax periods: a month or a quarter for VAT forms, a calendar year for DPFDP7. */
import type { IsoDate, TaxExportQuery } from "@kvitbit/domain/contract";
import { IsoDate as IsoDateSchema } from "@kvitbit/domain/contract";
import * as EffectString from "effect/String";
import { daysInMonth } from "../../../engines/calendar";
import type { XmlAttr } from "./xml";

export interface EpoPeriod {
  readonly year: number;
  readonly month: number | null;
  readonly quarter: number | null;
  readonly from: IsoDate;
  readonly to: IsoDate;
}

const pad2 = (n: number) => EffectString.padStart(2, "0")(String(n));

const isoDay = (year: number, month: number, day: number): IsoDate =>
  IsoDateSchema.make(`${EffectString.padStart(4, "0")(String(year))}-${pad2(month)}-${pad2(day)}`);

const monthEnd = (year: number, month: number): IsoDate =>
  isoDay(year, month, daysInMonth(year, month));

/** The period a validated query names (month, else quarter, else the whole year). */
export const periodOf = (q: Pick<TaxExportQuery, "year" | "month" | "quarter">): EpoPeriod => {
  const { year } = q;
  if (q.month !== undefined) {
    return {
      year,
      month: q.month,
      quarter: null,
      from: isoDay(year, q.month, 1),
      to: monthEnd(year, q.month),
    };
  }
  if (q.quarter !== undefined) {
    const first = (q.quarter - 1) * 3 + 1;
    return {
      year,
      month: null,
      quarter: q.quarter,
      from: isoDay(year, first, 1),
      to: monthEnd(year, first + 2),
    };
  }
  return { year, month: null, quarter: null, from: isoDay(year, 1, 1), to: isoDay(year, 12, 31) };
};

/** `rok` plus `mesic` or `ctvrt` (VetaD of the VAT forms). */
export const periodAttrs = (p: EpoPeriod): ReadonlyArray<XmlAttr> => [
  ["rok", String(p.year)],
  ["mesic", p.month === null ? undefined : String(p.month)],
  ["ctvrt", p.quarter === null ? undefined : String(p.quarter)],
];

/** `2026-11`, `2026-Q3` or `2025`, for file names. */
export const periodLabel = (p: EpoPeriod): string => {
  if (p.month !== null) return `${p.year}-${pad2(p.month)}`;
  if (p.quarter !== null) return `${p.year}-Q${p.quarter}`;
  return String(p.year);
};
