/** Account → Notifications: time zone, quiet hours and email digest cadence (ADR-0011). */
import type { AlertTopic, DigestMode } from "@kvitbit/domain/contract";
import type { Text as UiText } from "@kvitbit/ui-port";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import {
  DIGEST_MODES,
  type DigestRow,
  digestModeLabel,
  quietHoursSummary,
  supportedTimeZones,
  timeZoneOptions,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Banner,
  Button,
  SearchableSelect,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
} from "../../ui";

interface QuietHoursValue {
  readonly enabled: boolean;
  readonly start: string;
  readonly end: string;
}

export interface NotificationTimingViewProps {
  readonly timeZone: string;
  readonly quiet: QuietHoursValue;
  readonly quietError: UiText | null;
  readonly digest: ReadonlyArray<DigestRow>;
  readonly error: UiError | null;
  readonly onTimeZone: (zone: string) => void;
  readonly onQuietEdit: (quiet: QuietHoursValue) => void;
  readonly onQuietCommit: (quiet: QuietHoursValue) => void;
  readonly onDigest: (topic: AlertTopic, mode: DigestMode) => void;
}

function QuietHoursSection(props: NotificationTimingViewProps) {
  const { t, text } = useI18n();
  const { quiet } = props;
  return (
    <Section title={t("account.notifications.quietHours.title")}>
      <SwitchRow
        label={t("account.notifications.quietHours.toggle")}
        description={text(quietHoursSummary(quiet))}
        value={quiet.enabled}
        onChange={(enabled) => props.onQuietCommit({ ...quiet, enabled })}
      />
      {quiet.enabled ? (
        <View className="gap-2">
          <View className="flex-row gap-2">
            <View className="flex-1">
              <TextField
                label={t("account.notifications.quietHours.start")}
                value={quiet.start}
                onChangeText={(start) => props.onQuietEdit({ ...quiet, start })}
              />
            </View>
            <View className="flex-1">
              <TextField
                label={t("account.notifications.quietHours.end")}
                value={quiet.end}
                onChangeText={(end) => props.onQuietEdit({ ...quiet, end })}
              />
            </View>
          </View>
          {props.quietError === null ? null : <Banner tone="error" text={text(props.quietError)} />}
          <Button
            label={t("common.action.save")}
            kind="tonal"
            onPress={() => props.onQuietCommit(quiet)}
          />
        </View>
      ) : null}
    </Section>
  );
}

function DigestSection(props: NotificationTimingViewProps) {
  const { t, text } = useI18n();
  const choices = Arr.map(DIGEST_MODES, (mode) => ({
    value: mode,
    label: text(digestModeLabel(mode)),
  }));
  return (
    <Section title={t("account.notifications.digest.title")}>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("account.notifications.digest.intro")}
      </Text>
      {Arr.map(props.digest, (row) => (
        <SegmentedChoice
          key={row.topic}
          label={text(row.label)}
          value={row.mode}
          choices={choices}
          onChange={(mode) => props.onDigest(row.topic, mode)}
        />
      ))}
    </Section>
  );
}

export function NotificationTimingView(props: NotificationTimingViewProps) {
  const { t, text } = useI18n();
  const zones = timeZoneOptions({ supported: supportedTimeZones(), current: props.timeZone });
  return (
    <>
      {props.error === null ? null : (
        <Banner tone="error" text={text(describeError(props.error).text)} />
      )}
      <Section title={t("account.notifications.timeZone")}>
        <SearchableSelect
          label={t("account.notifications.timeZone")}
          value={props.timeZone}
          options={Arr.map(zones, (zone) => ({ value: zone, label: zone }))}
          onChange={props.onTimeZone}
          testID="notification-time-zone"
        />
        <Text variant="bodySmall" color="onSurfaceVariant">
          {t("account.notifications.timeZone.hint")}
        </Text>
      </Section>
      <QuietHoursSection {...props} />
      <DigestSection {...props} />
    </>
  );
}
