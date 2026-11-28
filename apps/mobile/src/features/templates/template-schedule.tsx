import type { IsoDate } from "@kvitbit/domain/contract";
import { formatDate } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { type Dispatch, type SetStateAction, useMemo } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Badge,
  type BadgeTone,
  Banner,
  Button,
  Card,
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
      {next !== null ? (
        <Text variant="meta" color="onSurfaceVariant">
          {t("templates.list.nextRun", {
            date: formatDate({ locale, date: next }),
          })}
        </Text>
      ) : null}
    </Card>
  );
}

interface ScheduleFieldsProps {
  readonly scheduleForm: ScheduleFormState;
  readonly setScheduleForm: Dispatch<SetStateAction<ScheduleFormState>>;
}

function ScheduleFields({ scheduleForm, setScheduleForm }: ScheduleFieldsProps) {
  const { t } = useI18n();
  return (
    <Section title={t("templates.schedule.every")}>
      <View className="flex-row items-end gap-2">
        <View className="w-[84px]">
          <TextField
            label="#"
            keyboardType="number-pad"
            value={scheduleForm.count}
            onChangeText={(count) => setScheduleForm((s) => ({ ...s, count }))}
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
            onChange={(unit) => setScheduleForm((s) => ({ ...s, unit }))}
          />
        </View>
      </View>
      <TextField
        label={t("templates.schedule.start")}
        placeholder="YYYY-MM-DD"
        value={scheduleForm.startOn}
        onChangeText={(startOn) => setScheduleForm((s) => ({ ...s, startOn }))}
      />
      <TextField
        label={t("templates.schedule.end")}
        placeholder="YYYY-MM-DD"
        value={scheduleForm.endOn}
        onChangeText={(endOn) => setScheduleForm((s) => ({ ...s, endOn }))}
      />
      <SegmentedChoice<"invoice" | "proforma">
        label={t("templates.schedule.issueAs")}
        value={scheduleForm.issueAs}
        choices={[
          { value: "invoice", label: t("enum.issueAs.invoice") },
          { value: "proforma", label: t("enum.issueAs.proforma") },
        ]}
        onChange={(issueAs) => setScheduleForm((s) => ({ ...s, issueAs }))}
      />
      <SwitchRow
        label={t("templates.schedule.autoSend")}
        value={scheduleForm.autoSend}
        onChange={(autoSend) => setScheduleForm((s) => ({ ...s, autoSend }))}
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
  readonly saving: boolean;
  readonly actionBusy: boolean;
  readonly onSave: () => void;
  readonly onDetach: () => void;
}

function ScheduleActions({
  saving,
  actionBusy,
  canDetach,
  onSave,
  onDetach,
}: ScheduleActionProps & {
  readonly canDetach: boolean;
}) {
  const { t } = useI18n();
  return (
    <View className="flex-row flex-wrap gap-2">
      <Button
        label={t("common.action.save")}
        busy={saving}
        onPress={onSave}
        testID="schedule-save"
      />
      {canDetach ? (
        <Button
          kind="danger"
          label={t("templates.schedule.detach")}
          busy={actionBusy}
          onPress={onDetach}
          testID="schedule-detach"
        />
      ) : null}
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
  setScheduleForm,
  ...actions
}: ScheduleFieldsProps &
  ScheduleActionProps & {
    readonly schedule: ScheduleViewData | null;
    readonly onResume: () => void;
  }) {
  const dates = useMemo(() => upcomingDates(scheduleForm), [scheduleForm]);
  return (
    <>
      <PausedSchedule schedule={schedule} onResume={onResume} />
      <ScheduleStatus schedule={schedule} />
      <ScheduleFields scheduleForm={scheduleForm} setScheduleForm={setScheduleForm} />
      <SchedulePreview dates={dates} />
      <ScheduleActions canDetach={schedule !== null} {...actions} />
    </>
  );
}
