/**
 * Reads a session's raw User-Agent as a person would describe the device: the browser, app or
 * tool, its operating system, and the device form behind the row icon. Pure, with no UA library;
 * an agent it cannot name reads as unknown rather than as raw text.
 */
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import type { SessionView } from "../shared/auth-port";
import { pragueIsoDate as pragueDate } from "../shared/dates";

/** The physical form behind a session; it picks the row icon. */
export type SessionDeviceForm = "phone" | "tablet" | "computer" | "terminal" | "unknown";

/** A browser or tool by its product name, the Kvitbit mobile app, or an agent we cannot name. */
export type SessionClient =
  | { readonly _tag: "Named"; readonly name: string }
  | { readonly _tag: "KvitbitApp" }
  | { readonly _tag: "Unknown" };

export interface SessionDevice {
  readonly client: SessionClient;
  /** Operating system ("macOS", "Android"); null when the agent does not say. */
  readonly system: string | null;
  readonly form: SessionDeviceForm;
}

type Rule<A> = readonly [pattern: RegExp, value: A];

const named = (name: string): SessionClient => ({ _tag: "Named", name });
const unknownClient: SessionClient = { _tag: "Unknown" };
const unknownDevice: SessionDevice = { client: unknownClient, system: null, form: "unknown" };
const app = (system: string): SessionDevice => ({
  client: { _tag: "KvitbitApp" },
  system,
  form: "phone",
});
const tool = (name: string): SessionDevice => ({
  client: named(name),
  system: null,
  form: "terminal",
});

// The app's React Native fetch sends okhttp's agent on Android and CFNetwork's on iOS.
const NON_BROWSERS: ReadonlyArray<Rule<SessionDevice>> = [
  [/^okhttp\//i, app("Android")],
  [/^Kvitbit\/|\bCFNetwork\//i, app("iOS")],
  [/^kvitbit-cli\//i, tool("Kvitbit CLI")],
  [/^curl\//i, tool("curl")],
  [/^Wget\//i, tool("Wget")],
  [/^HTTPie\//i, tool("HTTPie")],
  [/^PostmanRuntime\//i, tool("Postman")],
  [/^insomnia\//i, tool("Insomnia")],
  [/^(?:python-requests|python-httpx|Python-urllib|aiohttp)\//i, tool("Python")],
  [/^(?:node-fetch|undici|axios|node)\b/i, tool("Node.js")],
  [/^Go-http-client\//i, tool("Go")],
];

// Order matters: Chromium forks also carry `Chrome/`, and every Chromium agent carries `Safari/`.
const BROWSERS: ReadonlyArray<Rule<string>> = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\bOPR\/|\bOPT\/|\bOpera\b/, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bVivaldi\//, "Vivaldi"],
  [/\bYaBrowser\//, "Yandex Browser"],
  [/\bBrave\b/, "Brave"],
  [/\bDuckDuckGo\//, "DuckDuckGo"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\bChromium\//, "Chromium"],
  [/\b(?:Chrome|CriOS)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

// iPhone agents say "like Mac OS X" and Android agents say "Linux", so those come first.
const SYSTEMS: ReadonlyArray<Rule<readonly [name: string, form: SessionDeviceForm]>> = [
  [/\biPad\b/, ["iPadOS", "tablet"]],
  [/\b(?:iPhone|iPod)\b/, ["iOS", "phone"]],
  [/^(?=.*\bAndroid\b)(?=.*\bMobile\b)/, ["Android", "phone"]],
  [/\bAndroid\b/, ["Android", "tablet"]],
  [/\bCrOS\b/, ["ChromeOS", "computer"]],
  [/\bWindows\b/, ["Windows", "computer"]],
  [/\bMacintosh\b|\bMac OS X\b/, ["macOS", "computer"]],
  [/\bLinux\b|\bX11\b/, ["Linux", "computer"]],
];

const firstMatch = <A>(rules: ReadonlyArray<Rule<A>>, agent: string): Option.Option<A> =>
  Option.map(
    Arr.findFirst(rules, ([pattern]) => pattern.test(agent)),
    ([, value]) => value,
  );

const browserDevice = (agent: string): SessionDevice => {
  const system = firstMatch(SYSTEMS, agent);
  return {
    client: Option.match(firstMatch(BROWSERS, agent), {
      onNone: () => unknownClient,
      onSome: named,
    }),
    system: system.pipe(
      Option.map(([name]) => name),
      Option.getOrNull,
    ),
    form: system.pipe(
      Option.map(([, form]) => form),
      Option.getOrElse((): SessionDeviceForm => "unknown"),
    ),
  };
};

/** Classifies a session's User-Agent; a missing or blank agent is an unknown device. */
export const describeSession = (userAgent: string | null): SessionDevice => {
  const agent = Str.trim(userAgent ?? "");
  if (agent === "") return unknownDevice;
  return Option.getOrElse(firstMatch(NON_BROWSERS, agent), () => browserDevice(agent));
};

const SESSION_ORDER: Order.Order<SessionView> = Order.combine(
  Order.mapInput(Order.Boolean, (session: SessionView) => !session.current),
  // ISO-8601 timestamps from one server sort chronologically as strings.
  Order.flip(Order.mapInput(Order.String, (session: SessionView) => session.updatedAt)),
);

/** The current session first, then the most recently active. */
export const orderSessions = (sessions: ReadonlyArray<SessionView>): ReadonlyArray<SessionView> =>
  Arr.sort(sessions, SESSION_ORDER);

/** The Prague calendar day a session was last active; none when the server sent no timestamp. */
export const lastActiveDate = (session: SessionView) =>
  DateTime.make(session.updatedAt).pipe(
    Option.filter((at) => DateTime.toEpochMillis(at) > 0),
    Option.map(Fn.flow(DateTime.toDateUtc, pragueDate)),
  );
