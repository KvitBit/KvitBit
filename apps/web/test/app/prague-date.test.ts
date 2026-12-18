import { describe, expect, test } from "bun:test";
import { IsoDate } from "@kvitbit/domain";
import * as DateTime from "effect/DateTime";
import { millisUntilPragueMidnight, pragueDateAt } from "../../src/app/utc-date";

const ms = (iso: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

describe("Prague business date rollover", () => {
  test("rolls over at Europe/Prague midnight in winter (CET, UTC+1) and summer (CEST, UTC+2)", () => {
    // 22:59:59 UTC in winter is 23:59:59 CET (same day); 23:00:00 UTC is 00:00:00 CET (next day).
    expect(pragueDateAt(ms("2026-01-15T22:59:59Z"))).toBe(IsoDate.make("2026-01-15"));
    expect(pragueDateAt(ms("2026-01-15T23:00:00Z"))).toBe(IsoDate.make("2026-01-16"));
    expect(millisUntilPragueMidnight(ms("2026-01-15T22:59:59Z"))).toBe(1_000);

    // 21:59:59 UTC in summer is 23:59:59 CEST (same day); 22:00:00 UTC is 00:00:00 CEST (next day).
    expect(pragueDateAt(ms("2026-07-15T21:59:59Z"))).toBe(IsoDate.make("2026-07-15"));
    expect(pragueDateAt(ms("2026-07-15T22:00:00Z"))).toBe(IsoDate.make("2026-07-16"));
    expect(millisUntilPragueMidnight(ms("2026-07-15T21:59:59Z"))).toBe(1_000);
  });

  test("accounts for 23-hour spring-forward and 25-hour fall-back Prague DST days", () => {
    // 2026-03-29 starts at 2026-03-28T23:00:00Z (CET) and ends at 2026-03-29T22:00:00Z (CEST) = 23h.
    expect(millisUntilPragueMidnight(ms("2026-03-28T23:00:00Z"))).toBe(23 * 3_600_000);
    // 2026-10-25 starts at 2026-10-24T22:00:00Z (CEST) and ends at 2026-10-25T23:00:00Z (CET) = 25h.
    expect(millisUntilPragueMidnight(ms("2026-10-24T22:00:00Z"))).toBe(25 * 3_600_000);
  });
});
