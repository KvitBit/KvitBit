/**
 * Explicit calendar-date helpers for mobile features.
 * Each helper names its time zone explicitly so callers never mix UTC, local, and Prague dates.
 */
import { IsoDate } from "@kvitbit/domain/contract";
import { BUSINESS_TIME_ZONE } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Str from "effect/String";

/** Current UTC calendar date (`YYYY-MM-DD`). */
export const utcTodayIsoDate = (now?: Date): IsoDate =>
  IsoDate.make(
    DateTime.formatIsoDateUtc(now === undefined ? DateTime.nowUnsafe() : DateTime.makeUnsafe(now)),
  );

/** Today's device-local calendar date (`YYYY-MM-DD`). */
export const localTodayIsoDate = (now: Date = DateTime.toDateUtc(DateTime.nowUnsafe())): string => {
  const y = now.getFullYear();
  const m = Str.padStart(2, "0")(String(now.getMonth() + 1));
  const d = Str.padStart(2, "0")(String(now.getDate()));
  return `${y}-${m}-${d}`;
};

/** The calendar date in Europe/Prague (`YYYY-MM-DD`) of an instant. */
export const pragueIsoDate = (at: Date): IsoDate => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const year =
    Option.getOrUndefined(Arr.findFirst(parts, (p) => p.type === "year"))?.value ?? "2026";
  const month =
    Option.getOrUndefined(Arr.findFirst(parts, (p) => p.type === "month"))?.value ?? "01";
  const day = Option.getOrUndefined(Arr.findFirst(parts, (p) => p.type === "day"))?.value ?? "01";
  return IsoDate.make(`${year}-${month}-${day}`);
};

/** Current calendar date in Europe/Prague (`YYYY-MM-DD`). */
export const pragueTodayIsoDate = (now: Date = DateTime.toDateUtc(DateTime.nowUnsafe())): IsoDate =>
  pragueIsoDate(now);
