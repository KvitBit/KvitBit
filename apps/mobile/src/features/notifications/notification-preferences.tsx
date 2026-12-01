import type { NotificationChannel } from "@kvitbit/domain/contract";
import { describeError, type KvitbitApiClient, type UiError } from "@kvitbit/ui-port/api";
import {
  digestRows,
  notificationChannels,
  type PreferenceRow,
  preferenceRowsFor,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import { Banner, RemoteView, Section, SwitchRow, Text } from "../../ui";
import { NotificationTimingView } from "./notification-timing";
import { PushDevices } from "./push-devices";
import {
  type PreferenceToggleInput,
  useNotificationPreferences,
} from "./use-notification-preferences";
import { type Preferences, useNotificationTiming } from "./use-notification-timing";

/** Preferences plus whether push is on; a failed status check reads as push disabled. */
const getPreferences = (api: KvitbitApiClient) =>
  Effect.all(
    {
      prefs: api.notifications.getPreferences(),
      push: api.notifications.vapidPublicKey().pipe(
        Effect.map((v) => v.enabled),
        Effect.orElseSucceed(() => false),
      ),
    },
    { concurrency: "unbounded" },
  );

export function NotificationPreferencesView(props: {
  readonly rows: ReadonlyArray<PreferenceRow>;
  readonly error: UiError | null;
  readonly onToggle: (input: PreferenceToggleInput) => void;
}) {
  const { t, text } = useI18n();
  return (
    <>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("account.notifications.intro")}
      </Text>
      {props.error === null ? null : (
        <Banner tone="error" text={text(describeError(props.error).text)} />
      )}
      {Arr.map(props.rows, (row) => (
        <Section key={row.topic} title={text(row.label)}>
          {Arr.map(row.cells, (cell) => (
            <SwitchRow
              key={cell.channel}
              label={text(cell.label)}
              {...(cell.locked ? { description: t("account.notifications.mandatory") } : {})}
              value={cell.enabled}
              disabled={cell.locked}
              onChange={(enabled) =>
                props.onToggle({ topic: row.topic, channel: cell.channel, enabled })
              }
            />
          ))}
        </Section>
      ))}
    </>
  );
}

function LoadedPreferences(props: {
  readonly loaded: ReadonlyArray<PreferenceRow>;
  readonly channels: ReadonlyArray<NotificationChannel>;
}) {
  const prefs = useNotificationPreferences(props);
  return (
    <NotificationPreferencesView rows={prefs.rows} error={prefs.error} onToggle={prefs.toggle} />
  );
}

function LoadedTiming(props: { readonly loaded: Preferences }) {
  const timing = useNotificationTiming(props.loaded);
  return (
    <NotificationTimingView
      timeZone={timing.prefs.timeZone}
      quiet={timing.quiet}
      quietError={timing.quietError}
      digest={digestRows(timing.prefs)}
      error={timing.error}
      onTimeZone={timing.setTimeZone}
      onQuietEdit={timing.editQuiet}
      onQuietCommit={timing.commitQuiet}
      onDigest={timing.setDigest}
    />
  );
}

export function NotificationPreferences() {
  const remote = useRemote(getPreferences);
  return (
    <RemoteView state={remote.state} onRetry={remote.reload}>
      {({ prefs, push }) => {
        const channels = notificationChannels(push);
        return (
          <>
            <LoadedPreferences
              loaded={preferenceRowsFor({ prefs, channels })}
              channels={channels}
            />
            <LoadedTiming loaded={prefs} />
            {push ? <PushDevices /> : null}
          </>
        );
      }}
    </RemoteView>
  );
}
