import { describeError, type KvitbitApiClient, type UiError } from "@kvitbit/ui-port/api";
import { type PreferenceRow, preferenceRows } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import { Banner, RemoteView, Section, SwitchRow, Text } from "../../ui";
import {
  type PreferenceToggleInput,
  useNotificationPreferences,
} from "./use-notification-preferences";

const getPreferences = (api: KvitbitApiClient) => api.notifications.getPreferences();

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

function LoadedPreferences(props: { readonly loaded: ReadonlyArray<PreferenceRow> }) {
  const prefs = useNotificationPreferences(props.loaded);
  return (
    <NotificationPreferencesView rows={prefs.rows} error={prefs.error} onToggle={prefs.toggle} />
  );
}

export function NotificationPreferences() {
  const remote = useRemote(getPreferences);
  return (
    <RemoteView state={remote.state} onRetry={remote.reload}>
      {(value) => <LoadedPreferences loaded={preferenceRows(value)} />}
    </RemoteView>
  );
}
