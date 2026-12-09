import { WorkspaceSettingsPatch, type WorkspaceView } from "@kvitbit/domain/contract";
import { inWorkspace, type Remote, type UiError } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { Plus, X } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import {
  Button,
  Card,
  RemoteView,
  Section,
  SwitchRow,
  Text,
  TextField,
  ToggleListSkeleton,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { forkFeatureEffect } from "../ui-effect";
import { canEditWorkspaceSettings } from "./permissions";
import { type FormErrorState, fieldErrorText, noFormError } from "./settings-feedback";
import { parseWorkspaceView } from "./workspace-data";
import { WorkspaceSettingsFeedback } from "./workspace-settings-feedback";
import { useWorkspaceSettingsSave } from "./workspace-settings-save";

const DIGITS = /^\d+$/;

function useReminderSchedule(state: Remote<WorkspaceView, UiError>) {
  const [enabled, setEnabled] = useState(true);
  const [proformas, setProformas] = useState(false);
  const [offsets, setOffsets] = useState<ReadonlyArray<number>>([3, 10, 30]);
  const [newOffset, setNewOffset] = useState("");
  const [revision, setRevision] = useState(1);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  useEffect(() => {
    if (state._tag !== "Ready") return;
    const parsed = parseWorkspaceView(state.value);
    setEnabled(parsed.reminderPolicy.enabled);
    setProformas(parsed.reminderPolicy.proformas);
    setOffsets(parsed.reminderPolicy.offsetsDays);
    setRevision(parsed.revision);
    setErrorState(noFormError);
  }, [state]);

  const addOffset = () => {
    const parsed = Number.parseInt(Str.trim(newOffset), 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) return;
    if (!offsets.includes(parsed)) {
      setOffsets([...offsets, parsed].sort((a, b) => a - b));
    }
    setNewOffset("");
  };

  const removeOffset = (day: number) => {
    setOffsets(Arr.filter(offsets, (d) => d !== day));
  };

  return {
    enabled,
    setEnabled,
    proformas,
    setProformas,
    offsets,
    offsetEditor: { newOffset, setNewOffset, addOffset, removeOffset },
    revision,
    setRevision,
    errorState,
    setErrorState,
  };
}

function ReminderOffsets({
  offsets,
  offsetEditor: { newOffset, setNewOffset, addOffset, removeOffset },
  editable,
  errorState,
}: Pick<ReturnType<typeof useReminderSchedule>, "offsets" | "offsetEditor" | "errorState"> & {
  readonly editable: boolean;
}) {
  const i18n = useI18n();
  const { t } = i18n;

  return (
    <Section title={t("settings.reminders.offsets")}>
      <Card>
        {offsets.length === 0 ? (
          <Text variant="meta" color="onSurfaceVariant">
            {t("common.state.none")}
          </Text>
        ) : (
          <View className="flex-row flex-wrap gap-2">
            {Arr.map(offsets, (day) => (
              <Button
                key={day}
                kind="tonal"
                {...(editable ? { icon: X, disabled: false } : { disabled: true })}
                label={t("settings.reminders.offset", { count: day })}
                onPress={() => removeOffset(day)}
              />
            ))}
          </View>
        )}

        {editable && (
          <TextField
            label={t("settings.reminders.addOffset")}
            value={newOffset}
            keyboardType="number-pad"
            placeholder="14"
            error={fieldErrorText(errorState, ["reminderPolicy", "offsetsDays"], i18n)}
            onChangeText={setNewOffset}
            action={
              <Button
                testID="reminder-add-offset"
                kind="outlined"
                icon={Plus}
                label={t("common.action.add")}
                disabled={!DIGITS.test(Str.trim(newOffset))}
                onPress={addOffset}
              />
            }
          />
        )}
      </Card>
    </Section>
  );
}

/** Settings -> Reminders (flow 7.5): overdue reminder schedule with optimistic revision check. */
export function RemindersSection() {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const { t, local } = i18n;

  const editable = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const remote = useRemote(
    useCallback(
      (client: OnlineClient) => client.workspace.current({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );
  const schedule = useReminderSchedule(remote.state);
  const { enabled, setEnabled, proformas, setProformas, offsets, revision, setRevision } = schedule;
  const { errorState, setErrorState } = schedule;
  const { saving, save } = useWorkspaceSettingsSave({
    workspaceId: workspace.id,
    onSaved: (value) => {
      remote.set(value);
      setRevision(value.revision);
    },
    setErrorState,
  });

  const handleSave = Effect.fn("reminders-section.handleSave")(function* () {
    if (!editable) return;
    yield* save(revision, () =>
      WorkspaceSettingsPatch.make({
        reminderPolicy: {
          enabled,
          proformas,
          offsetsDays: [...offsets],
        },
      }),
    );
  });

  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<ToggleListSkeleton rows={3} label={t("common.state.loading")} />}
    >
      {() => (
        <View className="gap-4">
          <WorkspaceSettingsFeedback
            editable={editable}
            error={errorState}
            onReload={remote.reload}
          />

          <Section title={t("settings.reminders.title")}>
            <Card>
              <SwitchRow
                label={t("settings.reminders.enable")}
                value={enabled}
                disabled={!editable}
                onChange={setEnabled}
              />
              <SwitchRow
                label={local({
                  cs: "Posílat upomínky i pro zálohové faktury",
                  en: "Also send reminders for proforma invoices",
                  pl: "Wysyłaj przypomnienia także dla faktur proforma",
                  sk: "Posielať upomienky aj k zálohovým faktúram",
                  uk: "Надсилати нагадування також для рахунків-проформ",
                  vi: "Gửi nhắc thanh toán cả cho hóa đơn chiếu lệ",
                })}
                value={proformas}
                disabled={!editable || enabled !== true}
                onChange={setProformas}
              />
            </Card>
          </Section>

          <ReminderOffsets
            offsets={offsets}
            offsetEditor={schedule.offsetEditor}
            editable={editable}
            errorState={errorState}
          />

          {editable && (
            <Button
              testID="reminders-save"
              kind="filled"
              label={t("common.action.saveChanges")}
              busy={saving}
              onPress={() => forkFeatureEffect(handleSave())}
            />
          )}
        </View>
      )}
    </RemoteView>
  );
}
