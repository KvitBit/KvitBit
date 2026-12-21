/**
 * Explicit calendar-date helpers for mobile features.
 * Each helper names its time zone explicitly so callers never mix UTC, local, and Prague dates.
 */
import { IsoDate } from "@kvitbit/domain/contract";
import { pragueDate } from "@kvitbit/domain/engines";
import * as DateTime from "effect/DateTime";

/** Current UTC calendar date (`YYYY-MM-DD`). */
export const utcTodayIsoDate = (now?: Date): IsoDate =>
  IsoDate.make(
    DateTime.formatIsoDateUtc(now === undefined ? DateTime.nowUnsafe() : DateTime.makeUnsafe(now)),
  );

/** The calendar date in Europe/Prague (`YYYY-MM-DD`) of an instant. */
export const pragueIsoDate = (at: Date): IsoDate => pragueDate(at.getTime());

/** Current calendar date in Europe/Prague (`YYYY-MM-DD`). */
export const pragueTodayIsoDate = (now: Date = DateTime.toDateUtc(DateTime.nowUnsafe())): IsoDate =>
  pragueIsoDate(now);
