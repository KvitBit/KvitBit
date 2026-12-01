import { describe, expect, test } from "bun:test";
import { UserId } from "@kvitbit/domain/contract";
import {
  defaultSettings,
  digestSlot,
  dueDigest,
  isTimeZone,
  type NotificationSettings,
  quietUntil,
  resolvePreference,
  storedDigestMode,
} from "../../../src/modules/notifications/settings";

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
    expect(quietUntil(s, "2026-12-01T22:30:00.000Z")).toBe("2026-12-02T06:00:00.000Z");
    // 03:00 Prague -> 07:00 the same morning
    expect(quietUntil(s, "2026-12-02T02:00:00.000Z")).toBe("2026-12-02T06:00:00.000Z");
    // 12:00 Prague: outside
    expect(quietUntil(s, "2026-12-02T11:00:00.000Z")).toBeNull();
    // the end minute itself is outside
    expect(quietUntil(s, "2026-12-02T06:00:00.000Z")).toBeNull();
  });

  test("a daytime window, an equal start/end and a disabled window", () => {
    expect(quietUntil(quiet("12:00", "14:00"), "2026-12-02T11:30:00.000Z")).toBe(
      "2026-12-02T13:00:00.000Z",
    );
    expect(quietUntil(quiet("12:00", "12:00"), "2026-12-02T11:00:00.000Z")).toBeNull();
    expect(quietUntil(quiet("00:00", "23:59", false), "2026-12-02T11:00:00.000Z")).toBeNull();
  });

  test("the window end honours the recipient's zone and DST", () => {
    const ny = { ...quiet("22:00", "07:00"), timeZone: "America/New_York" };
    // 2026-07-01 23:00 EDT (UTC-4) -> 07:00 EDT = 11:00Z
    expect(quietUntil(ny, "2026-07-02T03:00:00.000Z")).toBe("2026-07-02T11:00:00.000Z");
    // Night of the 2026-03-29 Prague DST switch: 07:00 CEST = 05:00Z
    expect(quietUntil(quiet("22:00", "07:00"), "2026-03-28T23:00:00.000Z")).toBe(
      "2026-03-29T05:00:00.000Z",
    );
  });

  test("digest slots are 08:00 local, weekly on Monday", () => {
    // Wed 2026-12-02 10:00 Prague
    expect(digestSlot("daily", "Europe/Prague", "2026-12-02T09:00:00.000Z")).toBe(
      "2026-12-02T07:00:00.000Z",
    );
    // before 08:00 the slot is yesterday's
    expect(digestSlot("daily", "Europe/Prague", "2026-12-02T05:00:00.000Z")).toBe(
      "2026-12-01T07:00:00.000Z",
    );
    expect(digestSlot("weekly", "Europe/Prague", "2026-12-02T09:00:00.000Z")).toBe(
      "2026-11-30T07:00:00.000Z",
    );
    // Monday before 08:00 -> the previous Monday
    expect(digestSlot("weekly", "Europe/Prague", "2026-11-30T05:00:00.000Z")).toBe(
      "2026-11-23T07:00:00.000Z",
    );
  });

  test("a digest is due once per slot", () => {
    const at = "2026-12-02T09:00:00.000Z";
    const fresh = defaultSettings(U);
    expect(dueDigest("daily", fresh, at)).toBe("2026-12-02T07:00:00.000Z");
    expect(dueDigest("daily", { ...fresh, lastDailyDigestAt: at }, at)).toBeNull();
    expect(
      dueDigest("daily", { ...fresh, lastDailyDigestAt: "2026-12-01T07:05:00.000Z" }, at),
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
    expect(storedDigestMode("push", "daily", undefined)).toBe("instant");
    expect(storedDigestMode("email", undefined, "weekly")).toBe("weekly");
  });
});
