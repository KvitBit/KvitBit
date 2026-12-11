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
  SearchableSelect,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
} from "../../ui";
import { AutosaveStatus } from "../shared/autosave-status";
import type { UseAutosaveResult } from "../shared/use-autosave";

interface QuietHoursValue {
  readonly enabled: boolean;
  readonly start: string;
  readonly end: string;
}

export interface NotificationTimingViewProps {
  readonly timeZone: string;
  readonly quiet: QuietHoursValue;
  readonly quietError: UiText | null;
  readonly quietAutosave?: UseAutosaveResult | undefined;
  readonly digest: ReadonlyArray<DigestRow>;
  readonly error: UiError | null;
  readonly onTimeZone: (zone: string) => void;
  readonly onQuietEdit: (quiet: QuietHoursValue) => void;
  readonly onQuietCommit: (quiet: QuietHoursValue) => void;
  readonly onQuietBlur?: (() => void) | undefined;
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
      {quiet.enabled && (
        <View className="gap-2">
          <View className="flex-row gap-2">
            <View className="flex-1">
              <TextField
                label={t("account.notifications.quietHours.start")}
                value={quiet.start}
                onChangeText={(start) => props.onQuietEdit({ ...quiet, start })}
                onBlur={props.onQuietBlur}
              />
            </View>
            <View className="flex-1">
              <TextField
                label={t("account.notifications.quietHours.end")}
                value={quiet.end}
                onChangeText={(end) => props.onQuietEdit({ ...quiet, end })}
                onBlur={props.onQuietBlur}
              />
            </View>
          </View>
          {props.quietError !== null && <Banner tone="error" text={text(props.quietError)} />}
        </View>
      )}
      {props.quietAutosave !== undefined && (
        <AutosaveStatus state={props.quietAutosave.state} onRetry={props.quietAutosave.retry} />
      )}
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
      {props.error !== null && <Banner tone="error" text={text(describeError(props.error).text)} />}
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
