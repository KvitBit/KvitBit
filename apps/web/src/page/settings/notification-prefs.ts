/**
 * Account notification preferences (ADR-0009 phase 1): the page keeps the wire shape and derives
 * rows with ui-port `preferenceRows`, so an optimistic toggle edits that shape directly.
 */
import type { NotificationPreferences } from "@kvitbit/api-contract";
import type { AlertTopic, NotificationChannel } from "@kvitbit/domain/contract";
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
      channels: ViewModels.notificationChannels(true),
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
      preferences: [...data.preferences, { topic, channel, enabled, mandatory: false }],
    }),
    onSome: () => ({
      preferences: Arr.map(data.preferences, (p) =>
        matches(p) && !p.mandatory ? { ...p, enabled } : p,
      ),
    }),
  });
};
