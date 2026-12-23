import * as Arr from "effect/Array";
import * as Str from "effect/String";

export interface TimeOfDay {
  readonly hour: number; // 0..23
  readonly minute: number; // 0..59
}

const TIME_24_RE = /^(\d{2}):(\d{2})$/;
const pad2 = (n: number): string => Str.padStart(2, "0")(String(n));

/** Parses strict 24-hour `HH:MM` (`00:00`..`23:59`). */
export const parseTime24 = (value: string): TimeOfDay | undefined => {
  const match = TIME_24_RE.exec(Str.trim(value));
  if (match === null) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined;
  return { hour, minute };
};

export const formatTime24 = ({ hour, minute }: TimeOfDay): string =>
  `${pad2(hour)}:${pad2(minute)}`;

export const initialTimeOfDay = ({
  value,
  fallback = { hour: 9, minute: 0 },
}: {
  readonly value: string;
  readonly fallback?: TimeOfDay | undefined;
}): TimeOfDay => parseTime24(value) ?? fallback;

export const stepHour = ({
  hour,
  delta,
}: {
  readonly hour: number;
  readonly delta: number;
}): number => (((hour + delta) % 24) + 24) % 24;

export const stepMinute = ({
  minute,
  delta,
}: {
  readonly minute: number;
  readonly delta: number;
}): number => (((minute + delta) % 60) + 60) % 60;

/** 4 rows x 6 columns of 24 hours (`00`..`23`). */
export const HOUR_ROWS: ReadonlyArray<ReadonlyArray<number>> = Arr.chunksOf(
  Arr.makeBy(24, (i) => i),
  6,
);

/** 3 rows x 4 columns of 5-minute steps (`00`..`55`). */
export const MINUTE_ROWS: ReadonlyArray<ReadonlyArray<number>> = Arr.chunksOf(
  Arr.makeBy(12, (i) => i * 5),
  4,
);
