/**
 * Account notification preferences (ADR-0009 phase 1): the page keeps the wire shape and derives
 * rows with ui-port `preferenceRows`, so an optimistic toggle edits that shape directly.
 */
import type { NotificationPreferences, NotificationPreferencesPatch } from "@kvitbit/api-contract";
import type { AlertTopic, DigestMode, NotificationChannel } from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";

type Preferences = typeof NotificationPreferences.Type;

export interface Toggle {
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
}

/** The PATCH body, or None for a locked cell (ui-port `preferencePatch`). */
export const patchFor = ({
  data,
  toggle,
}: {
  readonly data: Preferences;
  readonly toggle: Toggle;
}) =>
  ViewModels.preferencePatch({
    rows: ViewModels.preferenceRowsFor({
      prefs: data,
      channels: ViewModels.notificationChannels({ push: true, webhook: true }),
    }),
    ...toggle,
  });

/** Sets one toggle; a topic and channel the server did not list yet gets a row. */
export const withToggle = ({
  data,
  toggle: { topic, channel, enabled },
}: {
  readonly data: Preferences;
  readonly toggle: Toggle;
}): Preferences => {
  const matches = (p: Preferences["preferences"][number]) =>
    p.topic === topic && p.channel === channel;
  return Option.match(Arr.findFirstIndex(data.preferences, matches), {
    onNone: () => ({
      ...data,
      preferences: [
        ...data.preferences,
        { topic, channel, enabled, mandatory: false, digestMode: "instant" as const },
      ],
    }),
    onSome: () => ({
      ...data,
      preferences: Arr.map(data.preferences, (p) =>
        matches(p) && !p.mandatory ? { ...p, enabled } : p,
      ),
    }),
  });
};

/** Sets the email cadence of one topic; a missing email row is added enabled. */
export const withDigest = ({
  data,
  topic,
  mode,
}: {
  readonly data: Preferences;
  readonly topic: AlertTopic;
  readonly mode: DigestMode;
}): Preferences => {
  const matches = (p: Preferences["preferences"][number]) =>
    p.topic === topic && p.channel === "email";
  return {
    ...data,
    preferences: Arr.some(data.preferences, matches)
      ? Arr.map(data.preferences, (p) => (matches(p) ? { ...p, digestMode: mode } : p))
      : [
          ...data.preferences,
          { topic, channel: "email", enabled: true, mandatory: false, digestMode: mode },
        ],
  };
};

/** Undoes only the fields a failed PATCH carried, so later successful saves stay shown. */
export const revertSettings = ({
  data,
  previous,
  payload,
}: {
  readonly data: Preferences;
  readonly previous: Preferences;
  readonly payload: typeof NotificationPreferencesPatch.Type;
}): Preferences => {
  const restored = Arr.reduce(payload.preferences ?? [], data, (acc, change) =>
    Option.match(
      Arr.findFirst(
        previous.preferences,
        (p) => p.topic === change.topic && p.channel === change.channel,
      ),
      {
        onNone: () => dropPreference(acc, change.topic, change.channel),
        onSome: (old) => restorePreference(acc, old),
      },
    ),
  );
  return {
    ...restored,
    timeZone: payload.timeZone === undefined ? restored.timeZone : previous.timeZone,
    quietHours: payload.quietHours === undefined ? restored.quietHours : previous.quietHours,
  };
};

function dropPreference(
  data: Preferences,
  topic: AlertTopic,
  channel: NotificationChannel,
): Preferences {
  return {
    ...data,
    preferences: Arr.filter(data.preferences, (p) => p.topic !== topic || p.channel !== channel),
  };
}

function restorePreference(
  data: Preferences,
  old: Preferences["preferences"][number],
): Preferences {
  const matches = (p: Preferences["preferences"][number]) =>
    p.topic === old.topic && p.channel === old.channel;
  return {
    ...data,
    preferences: Arr.some(data.preferences, matches)
      ? Arr.map(data.preferences, (p) =>
          matches(p) ? { ...p, enabled: old.enabled, digestMode: old.digestMode } : p,
        )
      : [...data.preferences, old],
  };
}
