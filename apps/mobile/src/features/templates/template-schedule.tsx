import type { IsoDate } from "@kvitbit/domain/contract";
import { formatDate } from "@kvitbit/ui-port/format";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { type ReactNode, useMemo } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Badge,
  type BadgeTone,
  Banner,
  Button,
  Card,
  DateField,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
} from "../../ui";
import {
  buildScheduleEvery,
  type CadenceUnit,
  previewOccurrences,
  type ScheduleFormState,
  type ScheduleState,
  type ScheduleViewData,
  scheduleStateOf,
} from "./model";

const scheduleTones = {
  active: "success",
  paused: "warning",
  ended: "neutral",
  none: "neutral",
} satisfies Record<ScheduleState, BadgeTone>;

function PausedSchedule({
  schedule,
  onResume,
}: {
  readonly schedule: ScheduleViewData | null;
  readonly onResume: () => void;
}) {
  const { t } = useI18n();
  if (schedule?.paused !== true) return null;
  const message = t("templates.runs.paused");
  return (
    <Banner
      tone="warning"
      text={schedule.pausedReason === null ? message : `${message} (${schedule.pausedReason})`}
      action={{ label: t("templates.runs.resume"), onPress: onResume }}
    />
  );
}

function ScheduleStatus({ schedule }: { readonly schedule: ScheduleViewData | null }) {
  const { t, locale } = useI18n();
  const state = scheduleStateOf(schedule);
  const next = schedule?.nextOccurrence ?? null;
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <Text variant="titleMedium" className="flex-1">
          {t("templates.schedule.title")}
        </Text>
        <Badge
          label={state === "none" ? t("common.state.none") : t(`enum.scheduleState.${state}`)}
          tone={scheduleTones[state]}
        />
      </View>
      {next !== null && (
        <Text variant="meta" color="onSurfaceVariant">
          {t("templates.list.nextRun", {
            date: formatDate({ locale, date: next }),
          })}
        </Text>
      )}
    </Card>
  );
}

export type ScheduleFormUpdater = (form: ScheduleFormState) => ScheduleFormState;

interface ScheduleFieldsProps {
  readonly scheduleForm: ScheduleFormState;
  readonly onScheduleChange: (updater: ScheduleFormUpdater, input?: AutosaveInput) => void;
  readonly onBlur: () => void;
}

function ScheduleFields({ scheduleForm, onScheduleChange, onBlur }: ScheduleFieldsProps) {
  const { t } = useI18n();
  return (
    <Section title={t("templates.schedule.every")}>
      <View className="flex-row items-end gap-2">
        <View className="w-21">
          <TextField
            label="#"
            keyboardType="number-pad"
            value={scheduleForm.count}
            onChangeText={(count) => onScheduleChange((s) => ({ ...s, count }), "text")}
            onBlur={onBlur}
            testID="schedule-count"
          />
        </View>
        <View className="flex-1">
          <SegmentedChoice<CadenceUnit>
            value={scheduleForm.unit}
            choices={[
              { value: "weeks", label: t("enum.cadenceUnit.weeks") },
              { value: "months", label: t("enum.cadenceUnit.months") },
              { value: "years", label: t("enum.cadenceUnit.years") },
            ]}
            onChange={(unit) => onScheduleChange((s) => ({ ...s, unit }), "discrete")}
          />
        </View>
      </View>
      <DateField
        label={t("templates.schedule.start")}
        value={scheduleForm.startOn}
        onChange={(startOn) => onScheduleChange((s) => ({ ...s, startOn }), "text")}
        onBlur={onBlur}
        testID="schedule-start-on"
      />
      <DateField
        label={t("templates.schedule.end")}
        value={scheduleForm.endOn}
        onChange={(endOn) => onScheduleChange((s) => ({ ...s, endOn }), "text")}
        onBlur={onBlur}
        clearable
        testID="schedule-end-on"
      />
      <SegmentedChoice<"invoice" | "proforma">
        label={t("templates.schedule.issueAs")}
        value={scheduleForm.issueAs}
        choices={[
          { value: "invoice", label: t("enum.issueAs.invoice") },
          { value: "proforma", label: t("enum.issueAs.proforma") },
        ]}
        onChange={(issueAs) => onScheduleChange((s) => ({ ...s, issueAs }), "discrete")}
      />
      <SwitchRow
        label={t("templates.schedule.autoSend")}
        value={scheduleForm.autoSend}
        onChange={(autoSend) => onScheduleChange((s) => ({ ...s, autoSend }), "discrete")}
      />
    </Section>
  );
}

function SchedulePreview({ dates }: { readonly dates: ReadonlyArray<IsoDate> }) {
  const { t, locale } = useI18n();
  if (dates.length === 0) return null;
  return (
    <Card>
      <Text variant="labelMedium" color="onSurfaceVariant">
        {t("templates.schedule.nextDates")}
      </Text>
      {Arr.map(dates, (d) => (
        <Text key={d} variant="bodyMedium" numeric>
          {formatDate({ locale, date: d })}
        </Text>
      ))}
    </Card>
  );
}

interface ScheduleActionProps {
  readonly actionBusy: boolean;
  readonly onDetach: () => void;
}

function ScheduleActions({
  actionBusy,
  canDetach,
  onDetach,
}: ScheduleActionProps & {
  readonly canDetach: boolean;
}) {
  const { t } = useI18n();
  if (!canDetach) return null;
  return (
    <View className="flex-row flex-wrap gap-2">
      <Button
        kind="danger"
        label={t("templates.schedule.detach")}
        busy={actionBusy}
        onPress={onDetach}
        testID="schedule-detach"
      />
    </View>
  );
}

const upcomingDates = ({
  unit,
  count,
  startOn,
  endOn,
}: ScheduleFormState): ReadonlyArray<IsoDate> => {
  const every = buildScheduleEvery(unit, count);
  if (every === null) return [];
  return previewOccurrences({
    startOn: Str.trim(startOn),
    every,
    endOn: Str.trim(endOn),
    count: 3,
  });
};

export function TemplateSchedule({
  schedule,
  onResume,
  scheduleForm,
  onScheduleChange,
  onBlur,
  autosaveStatus,
  ...actions
}: ScheduleFieldsProps &
  ScheduleActionProps & {
    readonly schedule: ScheduleViewData | null;
    readonly onResume: () => void;
    readonly autosaveStatus: ReactNode;
  }) {
  const dates = useMemo(() => upcomingDates(scheduleForm), [scheduleForm]);
  return (
    <>
      {autosaveStatus}
      <PausedSchedule schedule={schedule} onResume={onResume} />
      <ScheduleStatus schedule={schedule} />
      <ScheduleFields
        scheduleForm={scheduleForm}
        onScheduleChange={onScheduleChange}
        onBlur={onBlur}
      />
      <SchedulePreview dates={dates} />
      <ScheduleActions canDetach={schedule !== null} {...actions} />
    </>
  );
}
