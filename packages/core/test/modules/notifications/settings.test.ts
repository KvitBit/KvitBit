import { describe, expect, test } from "bun:test";
import { UserId } from "@kvitbit/domain/contract";
import {
  defaultSettings,
  digestSlot,
  dueDigest,
  isClockTime,
  isTimeZone,
  type NotificationSettings,
  nextDigestSlot,
  quietUntil,
  resolvePreference,
  storedDigestMode,
} from "../../../src/modules/notifications/settings";
import { switchedDigest } from "../../../src/modules/notifications/settings-repo";

const U = UserId.make("01960000-0000-7000-8000-000000000001");
const quiet = (start: string, end: string, enabled = true): NotificationSettings => ({
  ...defaultSettings(U),
  quietHours: { enabled, start, end },
});

describe("notification timing (ADR-0011)", () => {
  test("zones are validated through Intl", () => {
    expect(isTimeZone("Europe/Prague")).toBe(true);
    expect(isTimeZone("America/New_York")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
  });

  test("a window that wraps midnight defers until its end in local time", () => {
    const s = quiet("22:00", "07:00");
    // 23:30 Prague (CET, UTC+1) -> 07:00 next morning = 06:00Z
    expect(quietUntil({ settings: s, at: "2026-12-01T22:30:00.000Z" })).toBe(
      "2026-12-02T06:00:00.000Z",
    );
    // 03:00 Prague -> 07:00 the same morning
    expect(quietUntil({ settings: s, at: "2026-12-02T02:00:00.000Z" })).toBe(
      "2026-12-02T06:00:00.000Z",
    );
    // 12:00 Prague: outside
    expect(quietUntil({ settings: s, at: "2026-12-02T11:00:00.000Z" })).toBeNull();
    // the end minute itself is outside
    expect(quietUntil({ settings: s, at: "2026-12-02T06:00:00.000Z" })).toBeNull();
  });

  test("a daytime window, an equal start/end and a disabled window", () => {
    expect(quietUntil({ settings: quiet("12:00", "14:00"), at: "2026-12-02T11:30:00.000Z" })).toBe(
      "2026-12-02T13:00:00.000Z",
    );
    expect(
      quietUntil({ settings: quiet("12:00", "12:00"), at: "2026-12-02T11:00:00.000Z" }),
    ).toBeNull();
    expect(
      quietUntil({ settings: quiet("00:00", "23:59", false), at: "2026-12-02T11:00:00.000Z" }),
    ).toBeNull();
  });

  test("the window end honours the recipient's zone and DST", () => {
    const ny = { ...quiet("22:00", "07:00"), timeZone: "America/New_York" };
    // 2026-07-01 23:00 EDT (UTC-4) -> 07:00 EDT = 11:00Z
    expect(quietUntil({ settings: ny, at: "2026-07-02T03:00:00.000Z" })).toBe(
      "2026-07-02T11:00:00.000Z",
    );
    // Night of the 2026-03-29 Prague DST switch: 07:00 CEST = 05:00Z
    expect(quietUntil({ settings: quiet("22:00", "07:00"), at: "2026-03-28T23:00:00.000Z" })).toBe(
      "2026-03-29T05:00:00.000Z",
    );
  });

  test("digest slots are 08:00 local, weekly on Monday", () => {
    // Wed 2026-12-02 10:00 Prague
    expect(
      digestSlot({ kind: "daily", timeZone: "Europe/Prague", at: "2026-12-02T09:00:00.000Z" }),
    ).toBe("2026-12-02T07:00:00.000Z");
    // before 08:00 the slot is yesterday's
    expect(
      digestSlot({ kind: "daily", timeZone: "Europe/Prague", at: "2026-12-02T05:00:00.000Z" }),
    ).toBe("2026-12-01T07:00:00.000Z");
    expect(
      digestSlot({ kind: "weekly", timeZone: "Europe/Prague", at: "2026-12-02T09:00:00.000Z" }),
    ).toBe("2026-11-30T07:00:00.000Z");
    // Monday before 08:00 -> the previous Monday
    expect(
      digestSlot({ kind: "weekly", timeZone: "Europe/Prague", at: "2026-11-30T05:00:00.000Z" }),
    ).toBe("2026-11-23T07:00:00.000Z");
  });

  test("the next digest slot is strictly later, stays at 08:00 local across DST and weeks", () => {
    const next = (kind: "daily" | "weekly", at: string, timeZone = "Europe/Prague") =>
      nextDigestSlot({ kind, timeZone, at });
    // Wed 2026-12-02 10:00 Prague -> Thu 08:00; exactly at a slot -> the following one
    expect(next("daily", "2026-12-02T09:00:00.000Z")).toBe("2026-12-03T07:00:00.000Z");
    expect(next("daily", "2026-12-02T07:00:00.000Z")).toBe("2026-12-03T07:00:00.000Z");
    expect(next("daily", "2026-12-02T06:59:59.000Z")).toBe("2026-12-02T07:00:00.000Z");
    // Autumn switch (2026-10-25): Sat 08:30 CEST -> Sun 08:00 CET = 07:00Z
    expect(next("daily", "2026-10-24T06:30:00.000Z")).toBe("2026-10-25T07:00:00.000Z");
    // Spring switch (2026-03-29): Sat 09:00 CET -> Sun 08:00 CEST = 06:00Z
    expect(next("daily", "2026-03-28T08:00:00.000Z")).toBe("2026-03-29T06:00:00.000Z");
    // Weekly: Sunday -> next day's Monday; at Monday's slot -> the next Monday
    expect(next("weekly", "2026-12-06T10:00:00.000Z")).toBe("2026-12-07T07:00:00.000Z");
    expect(next("weekly", "2026-12-07T07:00:00.000Z")).toBe("2026-12-14T07:00:00.000Z");
    expect(next("weekly", "2026-12-07T06:59:00.000Z")).toBe("2026-12-07T07:00:00.000Z");
    // A week over the spring switch is 167 hours: Mon 08:00 CET -> Mon 08:00 CEST
    expect(next("weekly", "2026-03-23T07:00:00.000Z")).toBe("2026-03-30T06:00:00.000Z");
    // Another zone: New York 08:00 EST = 13:00Z
    expect(next("daily", "2026-12-02T14:00:00.000Z", "America/New_York")).toBe(
      "2026-12-03T13:00:00.000Z",
    );
  });

  test("a digest is due once per slot", () => {
    const at = "2026-12-02T09:00:00.000Z";
    const fresh = defaultSettings(U);
    expect(dueDigest({ kind: "daily", settings: fresh, at })).toBe("2026-12-02T07:00:00.000Z");
    expect(
      dueDigest({ kind: "daily", settings: { ...fresh, lastDailyDigestAt: at }, at }),
    ).toBeNull();
    expect(
      dueDigest({
        kind: "daily",
        settings: { ...fresh, lastDailyDigestAt: "2026-12-01T07:05:00.000Z" },
        at,
      }),
    ).toBe("2026-12-02T07:00:00.000Z");
  });

  test("resolution: mandatory, override, user preference, default", () => {
    const row = (enabled: boolean, digestMode: "instant" | "daily") => ({
      topic: "member.joined",
      channel: "email" as const,
      enabled,
      digestMode,
    });
    const base = { mandatory: false, channel: "email" as const };
    expect(resolvePreference({ ...base, override: undefined, user: undefined })).toEqual({
      enabled: true,
      digestMode: "instant",
    });
    expect(resolvePreference({ ...base, override: undefined, user: row(true, "daily") })).toEqual({
      enabled: true,
      digestMode: "daily",
    });
    expect(
      resolvePreference({ ...base, override: row(false, "instant"), user: row(true, "daily") }),
    ).toEqual({ enabled: false, digestMode: "instant" });
    expect(
      resolvePreference({
        mandatory: true,
        channel: "in_app",
        override: { ...row(false, "daily"), channel: "in_app" },
        user: undefined,
      }),
    ).toEqual({ enabled: true, digestMode: "instant" });
    expect(storedDigestMode({ channel: "push", requested: "daily", previous: undefined })).toBe(
      "instant",
    );
    expect(storedDigestMode({ channel: "email", requested: undefined, previous: "weekly" })).toBe(
      "weekly",
    );
  });

  test("isClockTime accepts HH:MM in 00:00..23:59 and rejects malformed times", () => {
    expect(isClockTime("00:00")).toBe(true);
    expect(isClockTime("23:59")).toBe(true);
    expect(isClockTime("24:00")).toBe(false);
    expect(isClockTime("12:60")).toBe(false);
    expect(isClockTime("9:00")).toBe(false);
    expect(isClockTime("not-a-time")).toBe(false);
  });

  test("switchedDigest returns the new digest kind only when email switches to daily or weekly", () => {
    expect(switchedDigest({ channel: "email", digestMode: "daily", previous: "instant" })).toBe(
      "daily",
    );
    expect(switchedDigest({ channel: "email", digestMode: "weekly", previous: "daily" })).toBe(
      "weekly",
    );
    expect(switchedDigest({ channel: "email", digestMode: "daily", previous: "daily" })).toBeNull();
    expect(
      switchedDigest({ channel: "email", digestMode: "instant", previous: "daily" }),
    ).toBeNull();
    expect(
      switchedDigest({ channel: "push", digestMode: "daily", previous: "instant" }),
    ).toBeNull();
  });
});
