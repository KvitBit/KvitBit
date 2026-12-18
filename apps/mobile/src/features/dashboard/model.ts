import { type DashboardView, IsoDate, type WorkspaceSummary } from "@kvitbit/domain/contract";
import { type Remote, Remote as RemoteOps } from "@kvitbit/ui-port/api";
import { parseIsoDate } from "@kvitbit/ui-port/format";
import { canWriteWorkspace, Period } from "@kvitbit/ui-port/view-models";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { pragueIsoDate as pragueDate, pragueTodayIsoDate as pragueToday } from "../shared/dates";
import { type DashboardDocument, parseDocumentSummaries } from "../shared/document-codecs";

export { type DashboardDocument, parseDocumentSummaries, pragueDate, pragueToday };

export const DASHBOARD_LIST_LIMIT = 5;

export type DashboardPeriodPreset = "this_month" | "last_month" | "this_quarter" | "this_year";

export interface DashboardPeriodRange {
  readonly from: IsoDate;
  readonly to: IsoDate;
  readonly reportPeriod: Period;
}

export interface RecentDashboardDocuments {
  readonly items: ReadonlyArray<DashboardDocument>;
  readonly hasDocuments: boolean;
}

export type DashboardActivity = DashboardView["recentActivity"][number];

export const projectRemote: {
  <A, B, E>(project: (value: A) => B): (remote: Remote<A, E>) => Remote<B, E>;
  <A, B, E>(remote: Remote<A, E>, project: (value: A) => B): Remote<B, E>;
} = Fn.dual(2, <A, B, E>(remote: Remote<A, E>, project: (value: A) => B): Remote<B, E> => {
  switch (remote._tag) {
    case "Idle":
      return remote;
    case "Loading":
      return { ...remote, stale: Option.map(remote.stale, project) };
    case "Ready":
      return { ...remote, value: project(remote.value) };
    case "Failed":
      return { ...remote, stale: Option.map(remote.stale, project) };
  }
});

const pad2 = (n: number): string => Str.padStart(2, "0")(String(n));

const isoOf = (year: number, month: number, day: number): IsoDate =>
  IsoDate.make(`${Str.padStart(4, "0")(String(year))}-${pad2(month)}-${pad2(day)}`);

const lastDayOfMonth = (year: number, month: number): number =>
  DateTime.makeUnsafe({ year, month, day: 1 }).pipe(DateTime.endOf("month"), DateTime.toPartsUtc)
    .day;

/** Inclusive `[from, to]` ISO dates and canonical `Period` string for a dashboard preset. */
export const periodRange: {
  (today: IsoDate): (preset: DashboardPeriodPreset) => DashboardPeriodRange;
  (preset: DashboardPeriodPreset, today: IsoDate): DashboardPeriodRange;
} = Fn.dual(2, (preset: DashboardPeriodPreset, today: IsoDate): DashboardPeriodRange => {
  const parsed = parseIsoDate(today) ?? { year: 2026, month: 1, day: 1 };
  const { year, month } = parsed;
  switch (preset) {
    case "this_month":
      return {
        from: isoOf(year, month, 1),
        to: isoOf(year, month, lastDayOfMonth(year, month)),
        reportPeriod: Period.make(`${year}-${pad2(month)}`),
      };
    case "last_month": {
      const prevYear = month === 1 ? year - 1 : year;
      const prevMonth = month === 1 ? 12 : month - 1;
      return {
        from: isoOf(prevYear, prevMonth, 1),
        to: isoOf(prevYear, prevMonth, lastDayOfMonth(prevYear, prevMonth)),
        reportPeriod: Period.make(`${prevYear}-${pad2(prevMonth)}`),
      };
    }
    case "this_quarter": {
      const quarter = Math.floor((month - 1) / 3) + 1;
      const startMonth = (quarter - 1) * 3 + 1;
      const endMonth = startMonth + 2;
      return {
        from: isoOf(year, startMonth, 1),
        to: isoOf(year, endMonth, lastDayOfMonth(year, endMonth)),
        reportPeriod: Period.make(`${year}-Q${quarter}`),
      };
    }
    case "this_year":
      return {
        from: isoOf(year, 1, 1),
        to: isoOf(year, 12, 31),
        reportPeriod: Period.make(`${year}`),
      };
  }
});

/** Returns a clamped 0..1 ratio for rendering cashflow bars without NaN/Infinity. */
export const cashflowBarRatio: {
  (max: BigDecimal.BigDecimal): (value: BigDecimal.BigDecimal) => number;
  (value: BigDecimal.BigDecimal, max: BigDecimal.BigDecimal): number;
} = Fn.dual(2, (value: BigDecimal.BigDecimal, max: BigDecimal.BigDecimal): number => {
  const num = Math.abs(BigDecimal.toNumberUnsafe(value));
  const denom = Math.abs(BigDecimal.toNumberUnsafe(max));
  if (!(Number.isFinite(num) && Number.isFinite(denom)) || denom <= 0) return 0;
  return Math.max(0, Math.min(1, num / denom));
});

/** Bar height percentage: 0 for exact zero (flat on baseline), otherwise at least 4% so small values stay visible. */
export const cashflowBarPercent: {
  (max: BigDecimal.BigDecimal): (value: BigDecimal.BigDecimal) => number;
  (value: BigDecimal.BigDecimal, max: BigDecimal.BigDecimal): number;
} = Fn.dual(2, (value: BigDecimal.BigDecimal, max: BigDecimal.BigDecimal): number => {
  const ratio = cashflowBarRatio(value, max);
  if (ratio <= 0) return 0;
  return Math.max(4, Math.round(ratio * 100));
});

export const maxCashflowAmount = (points: DashboardView["cashflow"]): BigDecimal.BigDecimal => {
  let max = BigDecimal.fromNumberUnsafe(0);
  for (const point of points) {
    const absIn = BigDecimal.abs(point.in.amount);
    const absOut = BigDecimal.abs(point.out.amount);
    if (BigDecimal.isGreaterThan(absIn, max)) max = absIn;
    if (BigDecimal.isGreaterThan(absOut, max)) max = absOut;
  }
  return max;
};

/** Latest month with non-zero cashflow, falling back to the final month in the series. */
export const defaultCashflowMonth = (points: DashboardView["cashflow"]): string | null => {
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const point = points[i];
    if (
      point !== undefined &&
      !(BigDecimal.isZero(point.in.amount) && BigDecimal.isZero(point.out.amount))
    ) {
      return point.month;
    }
  }
  return points.at(-1)?.month ?? null;
};

type DashboardViewMode = "loading" | "empty" | "dashboard";

const isInitialLoad = <A>(remote: Remote<A>): boolean =>
  remote._tag === "Idle" || (remote._tag === "Loading" && Option.isNone(remote.stale));

const hasKnownValue = <A>(remote: Remote<A>, predicate: (value: A) => boolean): boolean =>
  Option.match(RemoteOps.value(remote), {
    onNone: () => false,
    onSome: predicate,
  });

export const isWorkspaceEmpty: {
  (hasExpenses: Remote<boolean>): (documents: Remote<RecentDashboardDocuments>) => boolean;
  (documents: Remote<RecentDashboardDocuments>, hasExpenses: Remote<boolean>): boolean;
} = Fn.dual(
  2,
  (documents: Remote<RecentDashboardDocuments>, hasExpenses: Remote<boolean>): boolean =>
    documents._tag === "Ready" &&
    !documents.value.hasDocuments &&
    hasExpenses._tag === "Ready" &&
    !hasExpenses.value,
);

/**
 * Resolves whether the dashboard renders the empty-workspace checklist, an initial
 * loading placeholder while emptiness is still unknown, or the full dashboard.
 * Keeps `empty` stable during background refreshes so tab switches do not flash tiles.
 */
export const dashboardViewMode = ({
  workspace,
  documents,
  hasExpenses,
}: {
  readonly workspace: WorkspaceSummary;
  readonly documents: Remote<RecentDashboardDocuments>;
  readonly hasExpenses: Remote<boolean>;
}): DashboardViewMode => {
  if (!canWriteWorkspace(workspace)) return "dashboard";
  if (
    hasKnownValue(documents, (value) => value.hasDocuments) ||
    hasKnownValue(hasExpenses, Boolean)
  ) {
    return "dashboard";
  }
  if (isWorkspaceEmpty(documents, hasExpenses)) return "empty";
  if (documents._tag === "Failed" || hasExpenses._tag === "Failed") return "dashboard";
  if (isInitialLoad(documents) || isInitialLoad(hasExpenses)) return "loading";
  return "dashboard";
};
