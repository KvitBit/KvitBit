import { WorkspaceSettingsPatch, type WorkspaceView } from "@kvitbit/domain/contract";
import type { Remote, UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import Plus from "lucide-react-native/icons/plus";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useScopedStoreRemote } from "../../runtime/api-runtime";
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
import { AutosaveStatus } from "../shared/autosave-status";
import { canEditWorkspaceSettings } from "./permissions";
import { type FormErrorState, fieldErrorText, noFormError } from "./settings-feedback";
import { parseWorkspaceView } from "./workspace-data";
import { WorkspaceSettingsFeedback } from "./workspace-settings-feedback";
import { useWorkspaceSettingsAutosave } from "./workspace-settings-save";

const DIGITS = /^\d+$/;

function useReminderSchedule(state: Remote<WorkspaceView, UiError>) {
  const [enabled, setEnabled] = useState(true);
  const [proformas, setProformas] = useState(false);
  const [offsets, setOffsets] = useState<ReadonlyArray<number>>([3, 10, 30]);
  const [newOffset, setNewOffset] = useState("");
  const [revision, setRevision] = useState(1);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);
  const hydratedRef = useRef(false);
  const reloadingFromRef = useRef<WorkspaceView | null>(null);

  useEffect(() => {
    if (
      state._tag !== "Ready" ||
      state.refreshing ||
      hydratedRef.current ||
      state.value === reloadingFromRef.current
    )
      return;
    hydratedRef.current = true;
    reloadingFromRef.current = null;
    const parsed = parseWorkspaceView(state.value);
    setEnabled(parsed.reminderPolicy.enabled);
    setProformas(parsed.reminderPolicy.proformas);
    setOffsets(parsed.reminderPolicy.offsetsDays);
    setRevision(parsed.revision);
    setErrorState(noFormError);
  }, [state]);

  const resetHydration = () => {
    reloadingFromRef.current = state._tag === "Ready" ? state.value : null;
    hydratedRef.current = false;
  };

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
    resetHydration,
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
  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store.lookup({ kind: "workspace", workspaceId: workspace.id, policy: "networkFirst" }),
      [workspace.id],
    ),
    workspaceId: workspace.id,
    collections: [],
  });
  const schedule = useReminderSchedule(remote.state);
  const { enabled, setEnabled, proformas, setProformas, offsets, revision, setRevision } = schedule;
  const { errorState, setErrorState } = schedule;
  const stateRef = useRef({ enabled, proformas, offsets, revision });
  stateRef.current = { enabled, proformas, offsets, revision };

  const autosave = useWorkspaceSettingsAutosave({
    workspaceId: workspace.id,
    editable,
    getRevision: () => stateRef.current.revision,
    makePatch: () =>
      WorkspaceSettingsPatch.make({
        reminderPolicy: {
          enabled: stateRef.current.enabled,
          proformas: stateRef.current.proformas,
          offsetsDays: [...stateRef.current.offsets],
        },
      }),
    onAcknowledged: (value) => {
      stateRef.current = { ...stateRef.current, revision: value.revision };
    },
    onSaved: (value) => {
      remote.set(value);
      setRevision(value.revision);
    },
    setErrorState,
  });

  const handleToggleEnabled = (next: boolean) => {
    stateRef.current = { ...stateRef.current, enabled: next };
    setEnabled(next);
    if (editable) autosave.markDirty("discrete");
  };

  const handleToggleProformas = (next: boolean) => {
    stateRef.current = { ...stateRef.current, proformas: next };
    setProformas(next);
    if (editable) autosave.markDirty("discrete");
  };

  const offsetEditor = {
    ...schedule.offsetEditor,
    addOffset: () => {
      schedule.offsetEditor.addOffset();
      if (editable) autosave.markDirty("discrete");
    },
    removeOffset: (days: number) => {
      schedule.offsetEditor.removeOffset(days);
      if (editable) autosave.markDirty("discrete");
    },
  };

  const handleReload = () => {
    schedule.resetHydration();
    remote.reloadWith((store) =>
      store.lookup({ kind: "workspace", workspaceId: workspace.id, policy: "serverOnly" }),
    );
    autosave.markReloaded();
  };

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
            onReload={handleReload}
          />

          <Section title={t("settings.reminders.title")}>
            <Card>
              <SwitchRow
                label={t("settings.reminders.enable")}
                value={enabled}
                disabled={!editable}
                onChange={handleToggleEnabled}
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
                onChange={handleToggleProformas}
              />
            </Card>
          </Section>

          <ReminderOffsets
            offsets={offsets}
            offsetEditor={offsetEditor}
            editable={editable}
            errorState={errorState}
          />

          {editable && (
            <AutosaveStatus
              state={autosave.state}
              onRetry={autosave.retry}
              onReload={handleReload}
            />
          )}
        </View>
      )}
    </RemoteView>
  );
}
