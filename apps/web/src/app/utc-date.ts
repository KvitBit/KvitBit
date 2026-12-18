import { addDays, pragueDate, pragueStartOfDay } from "@kvitbit/domain/engines";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** Current business date in Europe/Prague (core-ports section 1). */
export const pragueDateAt = (now: number) => pragueDate(now);

/** Milliseconds until the next Europe/Prague midnight (handles CET/CEST DST transitions). */
export const millisUntilPragueMidnight = (now: number): number =>
  Math.max(1, pragueStartOfDay(addDays(pragueDate(now), 1)) - now);

const sleepUntilMidnight = Effect.flatMap(Clock.currentTimeMillis, (now) =>
  Effect.sleep(Duration.millis(millisUntilPragueMidnight(now))),
);

// A background tab can miss its timer. Check its date as soon as it becomes visible again.
export const browserDates = Stream.suspend(() =>
  Stream.make(undefined).pipe(
    Stream.concat(Stream.fromEffectRepeat(sleepUntilMidnight)),
    Stream.merge(
      Stream.fromEventListener(document, "visibilitychange").pipe(
        Stream.filter(() => document.visibilityState === "visible"),
      ),
    ),
    Stream.mapEffect(() => Effect.map(Clock.currentTimeMillis, pragueDateAt)),
    Stream.changes,
  ),
);
