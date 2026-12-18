import {
  type AlertTopic,
  type NotificationChannel,
  topicDefaultEnabled,
} from "@kvitbit/domain/contract";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import {
  digestRows,
  notificationChannels,
  type PreferenceRow,
  preferenceRowsFor,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useMemo } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import { Banner, Card, RemoteView, Section, SwitchRow, Text, ToggleListSkeleton } from "../../ui";
import { NotificationTimingView } from "./notification-timing";
import { PersonalWebhooks } from "./personal-webhooks";
import { PushDevices } from "./push-devices";
import {
  type PreferenceToggleInput,
  useNotificationPreferences,
} from "./use-notification-preferences";
import { type Preferences, useNotificationTiming } from "./use-notification-timing";

/** Preferences plus push transport status; a failed check reads as push disabled. */
const getPreferences = (api: OnlineClient) =>
  Effect.all(
    {
      prefs: api.notifications.getPreferences(),
      push: api.notifications.vapidPublicKey().pipe(
        Effect.map((v) => ({ enabled: v.enabled, fcm: v.transports.fcm })),
        Effect.orElseSucceed(() => ({ enabled: false, fcm: false })),
      ),
    },
    { concurrency: "unbounded" },
  );

function PreferenceGroup(props: {
  readonly title: string;
  readonly rows: ReadonlyArray<PreferenceRow>;
  readonly onToggle: (input: PreferenceToggleInput) => void;
}) {
  const { t, text } = useI18n();
  if (props.rows.length === 0) return null;
  return (
    <Section title={props.title}>
      {Arr.map(props.rows, (row) => (
        <Card key={row.topic} className="gap-1">
          <Text variant="titleSmall">{text(row.label)}</Text>
          <View>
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
          </View>
        </Card>
      ))}
    </Section>
  );
}

export function NotificationPreferencesView(props: {
  readonly rows: ReadonlyArray<PreferenceRow>;
  readonly error: UiError | null;
  readonly onToggle: (input: PreferenceToggleInput) => void;
}) {
  const { t, text } = useI18n();
  const operational = Arr.filter(props.rows, (row) => topicDefaultEnabled(row.topic));
  const business = Arr.filter(props.rows, (row) => !topicDefaultEnabled(row.topic));
  return (
    <View className="gap-5">
      {props.error !== null && <Banner tone="error" text={text(describeError(props.error).text)} />}
      <PreferenceGroup
        title={t("account.notifications.group.operational")}
        rows={operational}
        onToggle={props.onToggle}
      />
      <PreferenceGroup
        title={t("account.notifications.group.business")}
        rows={business}
        onToggle={props.onToggle}
      />
    </View>
  );
}

/** Email toggle as the switches show it; a missing cell reads as on. */
const emailEnabledIn = (rows: ReadonlyArray<PreferenceRow>, topic: AlertTopic): boolean =>
  Arr.findFirst(rows, (r) => r.topic === topic).pipe(
    Option.flatMap((row) =>
      Option.map(
        Arr.findFirst(row.cells, (c) => c.channel === "email"),
        (c) => c.enabled,
      ),
    ),
    Option.getOrElse(() => true),
  );

/** One owner for both sections, so a digest PATCH carries the live email toggle. */
function LoadedSettings(props: {
  readonly prefs: Preferences;
  readonly channels: ReadonlyArray<NotificationChannel>;
}) {
  const loaded = useMemo(
    () => preferenceRowsFor({ prefs: props.prefs, channels: props.channels }),
    [props.prefs, props.channels],
  );
  const toggles = useNotificationPreferences({ loaded, channels: props.channels });
  const timing = useNotificationTiming({
    loaded: props.prefs,
    emailEnabled: (topic) => emailEnabledIn(toggles.rows, topic),
  });
  return (
    <>
      <NotificationPreferencesView
        rows={toggles.rows}
        error={toggles.error}
        onToggle={toggles.toggle}
      />
      <NotificationTimingView
        timeZone={timing.prefs.timeZone}
        quiet={timing.quiet}
        quietError={timing.quietError}
        quietAutosave={timing.quietAutosave}
        digest={digestRows(timing.prefs)}
        error={timing.error}
        onTimeZone={timing.setTimeZone}
        onQuietEdit={timing.editQuiet}
        onQuietCommit={timing.commitQuiet}
        onQuietBlur={timing.flushQuiet}
        onDigest={timing.setDigest}
      />
    </>
  );
}

export function NotificationPreferences() {
  const remote = useRemote(getPreferences);
  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<ToggleListSkeleton rows={4} />}
    >
      {({ prefs, push }) => {
        const channels = notificationChannels({ push: push.enabled, webhook: true });
        return (
          <>
            <LoadedSettings prefs={prefs} channels={channels} />
            <PersonalWebhooks />
            {push.fcm && <PushDevices />}
          </>
        );
      }}
    </RemoteView>
  );
}
