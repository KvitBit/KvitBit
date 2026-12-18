/**
 * Personal delivery timing (ADR-0011): the IANA zone, quiet hours and the digest slots, plus the
 * channel resolution order (mandatory rule, Workspace override, user preference, topic default).
 * Pure functions over ISO instants; zone math goes through effect/DateTime (Intl underneath).
 */
import type { DigestMode, NotificationChannel, UserId } from "@kvitbit/domain/contract";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Str from "effect/String";

export const DEFAULT_TIME_ZONE = "Europe/Prague";
/** Local time of the daily digest and of the Monday weekly one. */
export const DIGEST_HOUR = 8;

export interface QuietHours {
  readonly enabled: boolean;
  /** `HH:MM`, 24-hour; the window may wrap midnight, equal start and end means none. */
  readonly start: string;
  readonly end: string;
}

export interface NotificationSettings {
  readonly userId: UserId;
  readonly timeZone: string;
  readonly quietHours: QuietHours;
  readonly lastDailyDigestAt: string | null;
  readonly lastWeeklyDigestAt: string | null;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: false, start: "22:00", end: "07:00" };

export const defaultSettings = (userId: UserId): NotificationSettings => ({
  userId,
  timeZone: DEFAULT_TIME_ZONE,
  quietHours: DEFAULT_QUIET_HOURS,
  lastDailyDigestAt: null,
  lastWeeklyDigestAt: null,
});

/** Whether `Intl` knows the zone (the HTTP edge answers 400 otherwise). */
export const isTimeZone = (zone: string): boolean => Option.isSome(DateTime.zoneMakeNamed(zone));

const CLOCK = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

export const isClockTime = (value: string): boolean => CLOCK.test(value);

const minutesOf = (clock: string): number => {
  const [h = "0", m = "0"] = Str.split(clock, ":");
  return Number(h) * 60 + Number(m);
};

const zoned = (iso: string, timeZone: string) =>
  DateTime.makeZonedUnsafe(iso, { timeZone: DateTime.zoneMakeNamedUnsafe(timeZone) });

/** The instant of local wall time `parts` in `timeZone` (DST gaps resolve forward). */
const localInstant = (
  parts: { readonly year: number; readonly month: number; readonly day: number },
  minutes: number,
  timeZone: string,
): string =>
  DateTime.formatIso(
    DateTime.makeZonedUnsafe(
      { ...parts, hour: Math.floor(minutes / 60), minute: minutes % 60 },
      { timeZone: DateTime.zoneMakeNamedUnsafe(timeZone), adjustForTimeZone: true },
    ),
  );

/** Local calendar day `offset` days after the day of `iso` in `timeZone`. */
const localDay = (iso: string, timeZone: string, offset: number) => {
  const parts = DateTime.toParts(zoned(iso, timeZone));
  // Calendar arithmetic on a UTC date of the local day avoids DST in the step itself.
  const day = DateTime.makeUnsafe({ year: parts.year, month: parts.month, day: parts.day }).pipe(
    DateTime.add({
      days: offset,
    }),
    DateTime.toPartsUtc,
  );
  return { year: day.year, month: day.month, day: day.day };
};

const inWindow = (now: number, start: number, end: number) =>
  start < end ? now >= start && now < end : now >= start || now < end;

/**
 * The end of the recipient's quiet window when `at` falls inside it, else null. A window may
 * wrap midnight; equal start and end means no quiet time.
 */
export const quietUntil = ({
  settings,
  at,
}: {
  readonly settings: NotificationSettings;
  readonly at: string;
}): string | null => {
  const { enabled, start, end } = settings.quietHours;
  const from = minutesOf(start);
  const to = minutesOf(end);
  if (!enabled || from === to) return null;
  const parts = DateTime.toParts(zoned(at, settings.timeZone));
  const now = parts.hour * 60 + parts.minute;
  if (!inWindow(now, from, to)) return null;
  return localInstant(localDay(at, settings.timeZone, now < to ? 0 : 1), to, settings.timeZone);
};

export type DigestKind = "daily" | "weekly";

/**
 * The latest digest slot at or before `at`: 08:00 local today (or yesterday before 08:00);
 * weekly, 08:00 of the latest Monday.
 */
export const digestSlot = ({
  kind,
  timeZone,
  at,
}: {
  readonly kind: DigestKind;
  readonly timeZone: string;
  readonly at: string;
}): string => {
  const parts = DateTime.toParts(zoned(at, timeZone));
  const beforeHour = parts.hour < DIGEST_HOUR;
  // `weekDay` is 0 on Sunday; days back to the latest Monday on or before today.
  const sinceMonday = (parts.weekDay + 6) % 7;
  let back: number;
  if (kind === "daily") back = Number(beforeHour);
  else back = sinceMonday === 0 && beforeHour ? 7 : sinceMonday;
  return localInstant(localDay(at, timeZone, -back), DIGEST_HOUR * 60, timeZone);
};

/**
 * The first digest slot strictly after `at`: 08:00 local on the next day (daily) or on the next
 * Monday (weekly). Steps whole local days, so a DST change keeps the slot at 08:00 local.
 */
export const nextDigestSlot = ({
  kind,
  timeZone,
  at,
}: {
  readonly kind: DigestKind;
  readonly timeZone: string;
  readonly at: string;
}): string => {
  const latest = digestSlot({ kind, timeZone, at });
  const days = kind === "daily" ? 1 : 7;
  return localInstant(localDay(latest, timeZone, days), DIGEST_HOUR * 60, timeZone);
};

/** The slot to claim when the digest is due at `at`, else null. */
export const dueDigest = ({
  kind,
  settings,
  at,
}: {
  readonly kind: DigestKind;
  readonly settings: NotificationSettings;
  readonly at: string;
}): string | null => {
  const slot = digestSlot({ kind, timeZone: settings.timeZone, at });
  const last = kind === "daily" ? settings.lastDailyDigestAt : settings.lastWeeklyDigestAt;
  return last === null || Date.parse(last) < Date.parse(slot) ? slot : null;
};

/** One stored preference (user-level or a Workspace override). */
export interface StoredPreference {
  readonly topic: string;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  readonly digestMode: DigestMode;
}

export interface EffectivePreference {
  readonly enabled: boolean;
  readonly digestMode: DigestMode;
}

/**
 * Resolution for one recipient, topic and channel (ADR-0011, ADR-0016): the mandatory rule, then
 * the Workspace override, then the user preference, then the topic default (`defaultEnabled`,
 * instant). Only email honours a non-instant digest mode.
 */
export const resolvePreference = (input: {
  readonly mandatory: boolean;
  readonly channel: NotificationChannel;
  readonly defaultEnabled?: boolean | undefined;
  readonly override: StoredPreference | undefined;
  readonly user: StoredPreference | undefined;
}): EffectivePreference => {
  const fallback: EffectivePreference = {
    enabled: input.defaultEnabled ?? true,
    digestMode: "instant",
  };
  const stored = input.override ?? input.user ?? fallback;
  const digestMode = input.channel === "email" ? stored.digestMode : "instant";
  return { enabled: input.mandatory || stored.enabled, digestMode };
};

/** The digest mode a change stores: only email keeps a non-instant mode. */
export const storedDigestMode = ({
  channel,
  requested,
  previous,
}: {
  readonly channel: NotificationChannel;
  readonly requested: DigestMode | undefined;
  readonly previous: DigestMode | undefined;
}): DigestMode => (channel === "email" ? (requested ?? previous ?? "instant") : "instant");
