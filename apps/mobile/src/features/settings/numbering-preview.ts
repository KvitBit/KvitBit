import { Numbering, pragueDate } from "@kvitbit/domain/engines";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Str from "effect/String";

const dateToPragueIso = (date?: Date) =>
  pragueDate(date === undefined ? DateTime.toEpochMillis(DateTime.nowUnsafe()) : date.getTime());

/** Whether `pattern` parses as a valid domain numbering pattern (including a single N-counter run). */
export const hasCounterToken = (pattern: string): boolean =>
  Result.isSuccess(Numbering.parsePattern(Str.trim(pattern)));

export const formatSeriesNumber: {
  (counter: number, date?: Date): (pattern: string) => string | null;
  (pattern: string, counter: number, date?: Date): string | null;
} = Fn.dual(
  (args) => Predicate.isString(args[0]),
  (pattern: string, counter: number, date?: Date): string | null => {
    const result = Numbering.preview(pattern, counter, dateToPragueIso(date), 1);
    return Result.isSuccess(result) ? (result.success[0] ?? null) : null;
  },
);

/** Previews the next `count` numbers (default 3) starting at `startCounter`. */
export const previewSeriesNumbers: {
  (
    startCounter: number,
    date?: Date,
    count?: number,
  ): (pattern: string) => ReadonlyArray<string> | null;
  (
    pattern: string,
    startCounter: number,
    date?: Date,
    count?: number,
  ): ReadonlyArray<string> | null;
} = Fn.dual(
  (args) => Predicate.isString(args[0]),
  (pattern: string, startCounter: number, date?: Date, count = 3): ReadonlyArray<string> | null => {
    const result = Numbering.preview(pattern, startCounter, dateToPragueIso(date), count);
    return Result.isSuccess(result) ? result.success : null;
  },
);
