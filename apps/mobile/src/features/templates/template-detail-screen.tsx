import {
  ContactId,
  type ContactView,
  type TemplateId,
  type TemplateView,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import { CachedCollection, type LocalStoreShape, type OnlineClient } from "@kvitbit/ui-port/local";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Archive, Check } from "lucide-react-native";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote, useScopedStoreRemote } from "../../runtime/api-runtime";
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
import { AutosaveStatus } from "../shared/autosave-status";
import { decodeTemplate, scheduleStateOf, type TemplateViewData } from "./model";
import { useTemplateActions } from "./template-actions";
import { TemplateEditor, type TemplateFormUpdater } from "./template-editor";
import { useTemplateFormSession } from "./template-form-session";
import { TemplateRuns } from "./template-runs";
import { type ScheduleFormUpdater, TemplateSchedule } from "./template-schedule";

export type TemplateDetailTab = "template" | "schedule" | "runs";

const templateScreenState = (isNew: boolean, loaded: TemplateViewData | null) => {
  const canUse = !isNew && loaded !== null;
  const hasActiveSchedule = canUse && scheduleStateOf(loaded.schedule) === "active";
  return {
    loaded,
    canUse,
    hasActiveSchedule,
    autosavesBody: canUse && !hasActiveSchedule,
  };
};

export function TemplateDetailScreen(props: {
  readonly id: TemplateId | "new";
  readonly initialTab?: TemplateDetailTab;
}) {
  const templateId = props.id === "new" ? null : props.id;
  const isNew = templateId === null;
  const { workspace } = useWorkspace();
  const { t, local } = useI18n();
  const [tab, setTab] = useState<TemplateDetailTab>(
    isNew ? "template" : (props.initialTab ?? "template"),
  );

  const { remote, loaded } = useTemplateDetails(workspace.id, templateId);
  const contactChoices = useTemplateContactChoices(workspace.id);
  const runs = useTemplateRunHistory(workspace.id, templateId, tab);
  const forms = useTemplateFormSession(loaded);
  const detail = templateScreenState(isNew, forms.baseLoaded ?? loaded);
  const actions = useTemplateActions({
    templateId,
    loaded: detail.loaded,
    loadedRef: forms.baseRef,
    settleTemplate: forms.settleTemplate,
    remote,
    form: forms.form,
    formRef: forms.formRef,
    scheduleFormRef: forms.scheduleFormRef,
  });
  const handlers = useTemplateScreenHandlers({
    forms,
    actions,
    remote,
    autosavesBody: detail.autosavesBody,
  });

  return (
    <Screen
      title={isNew ? t("templates.list.new") : (detail.loaded?.name ?? t("templates.editor.title"))}
      back
      actions={
        detail.canUse ? (
          <>
            {tab === "template" && detail.hasActiveSchedule && (
              <IconButton
                icon={Check}
                className="mr-2"
                label={local({
                  cs: "Použít změny",
                  en: "Apply changes",
                  pl: "Zastosuj zmiany",
                  sk: "Použiť zmeny",
                  uk: "Застосувати зміни",
                  vi: "Áp dụng thay đổi",
                })}
                disabled={actions.saving}
                onPress={actions.save}
                testID="template-apply"
              />
            )}
            <IconButton
              icon={Archive}
              label={t("common.action.archive")}
              onPress={actions.archive}
            />
          </>
        ) : null
      }
      footer={
        isNew ? (
          <Button
            label={t("common.action.create")}
            busy={actions.saving}
            onPress={actions.save}
            testID="template-create"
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
            canUse={detail.canUse}
            actionBusy={actions.actionBusy}
            onUse={actions.use}
            form={forms.form}
            onFieldChange={handlers.onTemplateFieldChange}
            onBlur={detail.autosavesBody ? actions.templateAutosave.flush : () => undefined}
            autosaveStatus={
              detail.autosavesBody ? (
                <AutosaveStatus
                  state={actions.templateAutosave.state}
                  onRetry={actions.templateAutosave.retry}
                  onReload={handlers.reloadTemplate}
                />
              ) : undefined
            }
            errMsg={actions.errMsg}
            contactChoices={contactChoices}
          />
        }
        schedule={(template) => (
          <TemplateSchedule
            schedule={template.schedule}
            scheduleForm={forms.scheduleForm}
            onScheduleChange={handlers.onScheduleFieldChange}
            onBlur={actions.scheduleAutosave.flush}
            autosaveStatus={
              <AutosaveStatus
                state={actions.scheduleAutosave.state}
                onRetry={actions.scheduleAutosave.retry}
                onReload={handlers.reloadTemplate}
              />
            }
            actionBusy={actions.actionBusy}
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

function useTemplateScreenHandlers({
  forms,
  actions,
  remote,
  autosavesBody,
}: {
  readonly forms: ReturnType<typeof useTemplateFormSession>;
  readonly actions: ReturnType<typeof useTemplateActions>;
  readonly remote: { readonly reload: () => void };
  readonly autosavesBody: boolean;
}) {
  const {
    formRef,
    setForm,
    scheduleFormRef,
    setScheduleForm,
    markBodyDirty,
    markScheduleDirty,
    requestSync,
  } = forms;
  const { templateAutosave, scheduleAutosave } = actions;

  const onTemplateFieldChange = useCallback(
    (updater: TemplateFormUpdater, input: AutosaveInput = "text") => {
      const next = updater(formRef.current);
      formRef.current = next;
      setForm(next);
      markBodyDirty();
      if (autosavesBody) templateAutosave.markDirty(input);
    },
    [autosavesBody, formRef, markBodyDirty, setForm, templateAutosave],
  );

  const onScheduleFieldChange = useCallback(
    (updater: ScheduleFormUpdater, input: AutosaveInput = "text") => {
      const next = updater(scheduleFormRef.current);
      scheduleFormRef.current = next;
      setScheduleForm(next);
      markScheduleDirty();
      scheduleAutosave.markDirty(input);
    },
    [markScheduleDirty, scheduleAutosave, scheduleFormRef, setScheduleForm],
  );

  const reloadTemplate = useCallback(() => {
    requestSync();
    remote.reload();
    templateAutosave.markReloaded();
    scheduleAutosave.markReloaded();
  }, [remote, requestSync, scheduleAutosave, templateAutosave]);

  return { onTemplateFieldChange, onScheduleFieldChange, reloadTemplate };
}

function useTemplateDetails(workspaceId: WorkspaceId, templateId: TemplateId | null) {
  const query = useMemo(() => {
    if (templateId === null) return null;
    return (client: OnlineClient) =>
      Effect.flatMap(client.templates.list({ params: { workspaceId } }), (templates) =>
        Option.match(
          Arr.findFirst(templates, (template) => template["id"] === templateId),
          {
            onSome: Effect.succeed,
            onNone: () => client.templates.get({ params: { workspaceId, templateId } }),
          },
        ),
      );
  }, [workspaceId, templateId]);
  const remote = useRemote({ call: query, workspaceId, collections: CachedCollection.literals });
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
  return useRemote({ call: query, workspaceId, collections: CachedCollection.literals });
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
  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreShape) =>
        store
          .list({ collection: "contacts", workspaceId, query: { limit: 50 } })
          .pipe(Effect.map((r) => r.value)),
      [workspaceId],
    ),
    workspaceId,
    collections: ["contacts"],
  });
  const { state } = remote;
  return useMemo(
    () => (state._tag === "Ready" ? Arr.flatMap(state.value.items, contactChoice) : []),
    [state],
  );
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
      <RemoteView
        state={state}
        onRetry={reload}
        loading={<DetailCardSkeleton rows={4} />}
        cachedNotice={true}
      >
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
