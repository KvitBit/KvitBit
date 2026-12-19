import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { SessionView } from "../shared/auth-port";
import {
  describeSession,
  lastActiveDate,
  orderSessions,
  type SessionDevice,
} from "./session-format";

const browser = (
  name: string,
  system: string | null,
  form: SessionDevice["form"],
): SessionDevice => ({ client: { _tag: "Named", name }, system, form });

const unknownDevice: SessionDevice = { client: { _tag: "Unknown" }, system: null, form: "unknown" };

describe("describeSession", () => {
  test.each<readonly [label: string, agent: string, expected: SessionDevice]>([
    [
      "Firefox on macOS",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:160.0) Gecko/20100101 Firefox/160.0",
      browser("Firefox", "macOS", "computer"),
    ],
    [
      "Firefox on Linux",
      "Mozilla/5.0 (X11; Linux x86_64; rv:160.0) Gecko/20100101 Firefox/160.0",
      browser("Firefox", "Linux", "computer"),
    ],
    [
      "Firefox on an Android phone",
      "Mozilla/5.0 (Android 17; Mobile; rv:161.0) Gecko/161.0 Firefox/161.0",
      browser("Firefox", "Android", "phone"),
    ],
    [
      "Firefox on an Android tablet",
      "Mozilla/5.0 (Android 14; Tablet; rv:126.0) Gecko/126.0 Firefox/126.0",
      browser("Firefox", "Android", "tablet"),
    ],
    [
      "Firefox on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/131.0 Mobile/15E148 Safari/605.1.15",
      browser("Firefox", "iOS", "phone"),
    ],
    [
      "Safari on iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      browser("Safari", "iOS", "phone"),
    ],
    [
      "Safari on iPad",
      "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      browser("Safari", "iPadOS", "tablet"),
    ],
    [
      "Safari on macOS",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
      browser("Safari", "macOS", "computer"),
    ],
    [
      "Chrome on Windows",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      browser("Chrome", "Windows", "computer"),
    ],
    [
      "Chrome on an Android phone",
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      browser("Chrome", "Android", "phone"),
    ],
    [
      "Chrome on an Android tablet",
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      browser("Chrome", "Android", "tablet"),
    ],
    [
      "Chrome on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
      browser("Chrome", "iOS", "phone"),
    ],
    [
      "Chrome on ChromeOS",
      "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      browser("Chrome", "ChromeOS", "computer"),
    ],
    [
      "Edge on Windows",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      browser("Edge", "Windows", "computer"),
    ],
    [
      "Edge on Android",
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0",
      browser("Edge", "Android", "phone"),
    ],
    [
      "Opera on Windows",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0",
      browser("Opera", "Windows", "computer"),
    ],
    [
      "Brave on Linux",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Brave/131",
      browser("Brave", "Linux", "computer"),
    ],
    [
      "Samsung Internet",
      "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
      browser("Samsung Internet", "Android", "phone"),
    ],
    [
      "an iOS in-app web view names only the system",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
      { client: { _tag: "Unknown" }, system: "iOS", form: "phone" },
    ],
    [
      "the Android app (okhttp)",
      "okhttp/4.9.2",
      { client: { _tag: "KvitbitApp" }, system: "Android", form: "phone" },
    ],
    [
      "the iOS app (CFNetwork)",
      "Kvitbit/1 CFNetwork/1568.100.1 Darwin/24.0.0",
      { client: { _tag: "KvitbitApp" }, system: "iOS", form: "phone" },
    ],
    ["the Kvitbit CLI", "kvitbit-cli/0.4.0", browser("Kvitbit CLI", null, "terminal")],
    ["curl", "curl/8.5.0", browser("curl", null, "terminal")],
    ["Python requests", "python-requests/2.32.3", browser("Python", null, "terminal")],
    [
      "Node.js fetch",
      "node-fetch/1.0 (+https://github.com/bitinn/node-fetch)",
      browser("Node.js", null, "terminal"),
    ],
    ["an unrecognised agent", "SomeCrawler", unknownDevice],
    ["an empty agent (Better Auth's missing value)", "", unknownDevice],
    ["a blank agent", "   ", unknownDevice],
  ])("%s", (_label, agent, expected) => {
    expect(describeSession(agent)).toEqual(expected);
  });

  test("a missing agent is an unknown device", () => {
    expect(describeSession(null)).toEqual(unknownDevice);
  });
});

const session = (id: string, current: boolean, updatedAt: string): SessionView => ({
  id,
  current,
  userAgent: null,
  ipAddress: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt,
  expiresAt: "2026-12-31T00:00:00.000Z",
});

describe("orderSessions", () => {
  test("puts the current session first, then the most recently active", () => {
    const ordered = orderSessions([
      session("old", false, "2026-11-20T08:00:00.000Z"),
      session("recent", false, "2026-12-03T08:00:00.000Z"),
      session("current", true, "2026-11-01T08:00:00.000Z"),
      session("middle", false, "2026-12-01T08:00:00.000Z"),
    ]);
    expect(Arr.map(ordered, (s) => s.id)).toEqual(["current", "recent", "middle", "old"]);
  });

  test("keeps the given order for ties", () => {
    const ordered = orderSessions([
      session("a", false, "2026-12-01T08:00:00.000Z"),
      session("b", false, "2026-12-01T08:00:00.000Z"),
    ]);
    expect(Arr.map(ordered, (s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("lastActiveDate", () => {
  const dayOf = (updatedAt: string): string | null =>
    lastActiveDate(session("s", false, updatedAt)).pipe(Option.getOrNull);

  test("is the Prague calendar day of the last refresh", () => {
    // 23:30 UTC is already the next day in Prague (UTC+1 in winter).
    expect(dayOf("2026-12-03T23:30:00.000Z")).toBe("2026-12-04");
    expect(dayOf("2026-12-03T10:00:00.000Z")).toBe("2026-12-03");
  });

  test("is none for the epoch placeholder or an unreadable timestamp", () => {
    expect(dayOf("1970-01-01T00:00:00.000Z")).toBeNull();
    expect(dayOf("not a date")).toBeNull();
  });
});
