import {
  ContactId,
  type ContactView,
  type TemplateId,
  type TemplateView,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import type { LocalStoreShape, OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Archive } from "lucide-react-native";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote, useStoreRemote } from "../../runtime/api-runtime";
import {
  Banner,
  Button,
  type Choice,
  DetailCardSkeleton,
  IconButton,
  RemoteView,
  Screen,
  SegmentedChoice,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { todayIsoDate } from "../expenses/model";
import {
  decodeTemplate,
  emptyTemplateForm,
  scheduleFormFromView,
  type TemplateViewData,
  templateFormFromView,
} from "./model";
import { useTemplateActions } from "./template-actions";
import { TemplateEditor } from "./template-editor";
import { TemplateRuns } from "./template-runs";
import { TemplateSchedule } from "./template-schedule";

export type TemplateDetailTab = "template" | "schedule" | "runs";

export function TemplateDetailScreen(props: {
  readonly id: TemplateId | "new";
  readonly initialTab?: TemplateDetailTab;
}) {
  const templateId = props.id === "new" ? null : props.id;
  const isNew = templateId === null;
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const [tab, setTab] = useState<TemplateDetailTab>(
    isNew ? "template" : (props.initialTab ?? "template"),
  );

  const { remote, loaded } = useTemplateDetails(workspace.id, templateId);
  const contactChoices = useTemplateContactChoices(workspace.id);
  const runs = useTemplateRunHistory(workspace.id, templateId, tab);
  const { form, setForm, scheduleForm, setScheduleForm } = useTemplateForms(loaded);
  const actions = useTemplateActions({ templateId, loaded, remote, form, scheduleForm });
  const canUse = !isNew && loaded !== null;

  return (
    <Screen
      title={isNew ? t("templates.list.new") : (loaded?.name ?? t("templates.editor.title"))}
      back
      actions={
        canUse ? (
          <IconButton icon={Archive} label={t("common.action.archive")} onPress={actions.archive} />
        ) : null
      }
      footer={
        tab === "template" ? (
          <Button
            label={t("common.action.save")}
            busy={actions.saving}
            onPress={actions.save}
            testID="template-save"
          />
        ) : undefined
      }
    >
      {actions.bannerError !== null && <Banner text={actions.bannerError} />}
      <TemplateDetailContent
        isNew={isNew}
        tab={tab}
        onTabChange={setTab}
        state={remote.state}
        reload={remote.reload}
        editor={
          <TemplateEditor
            canUse={canUse}
            actionBusy={actions.actionBusy}
            onUse={actions.use}
            form={form}
            setForm={setForm}
            errMsg={actions.errMsg}
            contactChoices={contactChoices}
          />
        }
        schedule={(template) => (
          <TemplateSchedule
            schedule={template.schedule}
            scheduleForm={scheduleForm}
            setScheduleForm={setScheduleForm}
            saving={actions.saving}
            actionBusy={actions.actionBusy}
            onSave={actions.saveSchedule}
            onDetach={actions.removeSchedule}
            onResume={actions.resumeSchedule}
          />
        )}
        runs={
          <TemplateRuns state={runs.state} reload={runs.reload} workspaceSlug={workspace.slug} />
        }
      />
    </Screen>
  );
}

function useTemplateDetails(workspaceId: WorkspaceId, templateId: TemplateId | null) {
  const query = useMemo(() => {
    if (templateId === null) return null;
    return (client: OnlineClient) => client.templates.get({ params: { workspaceId, templateId } });
  }, [workspaceId, templateId]);
  const remote = useRemote(query);
  const ready = remote.state._tag === "Ready" ? remote.state.value : null;
  // Keep the form sync tied to the server response across local edits.
  const loaded = useMemo(() => (ready === null ? null : decodeTemplate(ready)), [ready]);
  return { remote, loaded };
}

function useTemplateRunHistory(
  workspaceId: WorkspaceId,
  templateId: TemplateId | null,
  tab: TemplateDetailTab,
) {
  const query = useMemo(() => {
    if (templateId === null || tab !== "runs") return null;
    return (client: OnlineClient) =>
      client.templates.runs({
        params: { workspaceId, templateId },
        query: { limit: 30 },
      });
  }, [workspaceId, templateId, tab]);
  return useRemote(query);
}

const decodeContactChoice = Schema.decodeUnknownOption(
  Schema.Struct({ id: ContactId, name: Schema.optional(Schema.String) }),
);

const contactChoice = (contact: ContactView): ReadonlyArray<Choice<string>> => {
  const decoded = decodeContactChoice(contact);
  if (decoded._tag === "None") return [];
  const { id, name } = decoded.value;
  return [{ value: id, label: name ?? id }];
};

function useTemplateContactChoices(workspaceId: WorkspaceId) {
  const remote = useStoreRemote(
    useCallback(
      (store: LocalStoreShape) =>
        store
          .list({ collection: "contacts", workspaceId, query: { limit: 50 } })
          .pipe(Effect.map((r) => r.value)),
      [workspaceId],
    ),
  );
  const { state } = remote;
  return useMemo(
    () => (state._tag === "Ready" ? Arr.flatMap(state.value.items, contactChoice) : []),
    [state],
  );
}

function useTemplateForms(loaded: TemplateViewData | null) {
  const [form, setForm] = useState(emptyTemplateForm);
  const [scheduleForm, setScheduleForm] = useState(() =>
    scheduleFormFromView(null, "invoice", todayIsoDate()),
  );
  useEffect(() => {
    if (loaded === null) return;
    setForm(templateFormFromView(loaded));
    setScheduleForm(scheduleFormFromView(loaded.schedule, loaded.kind, todayIsoDate()));
  }, [loaded]);
  return { form, setForm, scheduleForm, setScheduleForm };
}

function TemplateTabs({
  tab,
  onChange,
}: {
  readonly tab: TemplateDetailTab;
  readonly onChange: (tab: TemplateDetailTab) => void;
}) {
  const { t } = useI18n();
  const choices: ReadonlyArray<Choice<TemplateDetailTab>> = useMemo(
    () => [
      { value: "template", label: t("templates.editor.title") },
      { value: "schedule", label: t("templates.schedule.title") },
      { value: "runs", label: t("templates.runs.title") },
    ],
    [t],
  );
  return <SegmentedChoice value={tab} choices={choices} onChange={onChange} />;
}

function SavedTemplateContent({
  raw,
  tab,
  editor,
  schedule,
  runs,
}: {
  readonly raw: TemplateView;
  readonly tab: TemplateDetailTab;
  readonly editor: ReactNode;
  readonly schedule: (template: TemplateViewData) => ReactNode;
  readonly runs: ReactNode;
}) {
  const { t } = useI18n();
  const template = decodeTemplate(raw);
  if (template === null) return <Banner text={t("error.unknown")} />;
  if (tab === "schedule") return schedule(template);
  if (tab === "runs") return runs;
  return editor;
}

function TemplateDetailContent({
  isNew,
  tab,
  onTabChange,
  state,
  reload,
  editor,
  schedule,
  runs,
}: {
  readonly isNew: boolean;
  readonly tab: TemplateDetailTab;
  readonly onTabChange: (tab: TemplateDetailTab) => void;
  readonly state: Remote<TemplateView>;
  readonly reload: () => void;
  readonly editor: ReactNode;
  readonly schedule: (template: TemplateViewData) => ReactNode;
  readonly runs: ReactNode;
}) {
  if (isNew) return editor;
  return (
    <>
      <TemplateTabs tab={tab} onChange={onTabChange} />
      <RemoteView state={state} onRetry={reload} loading={<DetailCardSkeleton rows={4} />}>
        {(raw) => (
          <SavedTemplateContent
            raw={raw}
            tab={tab}
            editor={editor}
            schedule={schedule}
            runs={runs}
          />
        )}
      </RemoteView>
    </>
  );
}
