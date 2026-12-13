import {
  ContactId,
  type ContactView,
  type TemplateId,
  type TemplateView,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { type Remote, UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreShape, OnlineClient } from "@kvitbit/ui-port/local";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Archive, Check } from "lucide-react-native";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { todayIsoDate } from "../expenses/model";
import { AutosaveStatus } from "../shared/autosave-status";
import { useConflictReload } from "../shared/use-conflict-reload";
import {
  decodeTemplate,
  emptyTemplateForm,
  scheduleFormFromView,
  scheduleStateOf,
  type TemplateViewData,
  templateFormFromView,
} from "./model";
import { useTemplateActions } from "./template-actions";
import { TemplateEditor, type TemplateFormUpdater } from "./template-editor";
import { TemplateRuns } from "./template-runs";
import { type ScheduleFormUpdater, TemplateSchedule } from "./template-schedule";

export type TemplateDetailTab = "template" | "schedule" | "runs";

interface TemplateDetailProps {
  readonly id: TemplateId | "new";
  readonly initialTab?: TemplateDetailTab;
}

export function TemplateDetailScreen(props: TemplateDetailProps) {
  const { workspace } = useWorkspace();
  return (
    <TemplateDetail
      key={`${workspace.id}/${props.id}`}
      templateId={props.id === "new" ? null : props.id}
      initialTab={props.id === "new" ? "template" : (props.initialTab ?? "template")}
    />
  );
}

function TemplateDetail({
  templateId,
  initialTab,
}: {
  readonly templateId: TemplateId | null;
  readonly initialTab: TemplateDetailTab;
}) {
  const isNew = templateId === null;
  const { workspace } = useWorkspace();
  const { t, local } = useI18n();
  const [tab, setTab] = useState(initialTab);

  const { remote, loaded: observed } = useTemplateDetails(workspace.id, templateId);
  const contactChoices = useTemplateContactChoices(workspace.id);
  const runs = useTemplateRunHistory(workspace.id, templateId, tab);
  const forms = useTemplateForms(observed);
  const { loaded } = forms;
  const actions = useTemplateActions({
    templateId,
    loaded,
    remote: {
      set: (raw) => {
        forms.setLoaded(decodeTemplate(raw));
        remote.set(raw);
      },
      conflict: () => forms.setConflict(true),
    },
    form: forms.form,
    formRef: forms.formRef,
    scheduleFormRef: forms.scheduleFormRef,
  });
  const canUse = !isNew && loaded !== null;
  const hasActiveSchedule = canUse && scheduleStateOf(loaded.schedule) === "active";
  const autosavesBody = canUse && !hasActiveSchedule;
  const handlers = useTemplateScreenHandlers({ forms, actions, remote, autosavesBody });

  return (
    <Screen
      title={isNew ? t("templates.list.new") : (loaded?.name ?? t("templates.editor.title"))}
      back
      actions={
        canUse ? (
          <>
            {tab === "template" && hasActiveSchedule && (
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
      <TemplateFeedback
        conflict={forms.conflict}
        tab={tab}
        actions={actions}
        reload={handlers.reloadTemplate}
      />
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
            form={forms.form}
            onFieldChange={handlers.onTemplateFieldChange}
            onBlur={autosavesBody ? actions.templateAutosave.flush : () => undefined}
            autosaveStatus={
              autosavesBody ? (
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
            schedule={loaded === null ? template.schedule : loaded.schedule}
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

function TemplateFeedback({
  conflict,
  tab,
  actions,
  reload,
}: {
  readonly conflict: boolean;
  readonly tab: TemplateDetailTab;
  readonly actions: ReturnType<typeof useTemplateActions>;
  readonly reload: () => void;
}) {
  const { t } = useI18n();
  const inlineConflict =
    (tab === "template" && actions.templateAutosave.state.status._tag === "Stale") ||
    (tab === "schedule" && actions.scheduleAutosave.state.status._tag === "Stale");
  return (
    <>
      {conflict && !inlineConflict && (
        <Banner
          tone="warning"
          text={t("error.conflict.revision_changed")}
          action={{ label: t("common.action.reload"), onPress: reload }}
        />
      )}
      {actions.bannerError !== null && <Banner text={actions.bannerError} />}
    </>
  );
}

function useTemplateScreenHandlers({
  forms,
  actions,
  remote,
  autosavesBody,
}: {
  readonly forms: ReturnType<typeof useTemplateForms>;
  readonly actions: ReturnType<typeof useTemplateActions>;
  readonly remote: { readonly set: (raw: TemplateView) => void };
  readonly autosavesBody: boolean;
}) {
  const { formRef, setForm, scheduleFormRef, setScheduleForm, hydrate } = forms;
  const { templateAutosave, scheduleAutosave } = actions;

  const onTemplateFieldChange = useCallback(
    (updater: TemplateFormUpdater, input: AutosaveInput = "text") => {
      const next = updater(formRef.current);
      formRef.current = next;
      setForm(next);
      if (autosavesBody) templateAutosave.markDirty(input);
    },
    [autosavesBody, formRef, setForm, templateAutosave],
  );

  const onScheduleFieldChange = useCallback(
    (updater: ScheduleFormUpdater, input: AutosaveInput = "text") => {
      const next = updater(scheduleFormRef.current);
      scheduleFormRef.current = next;
      setScheduleForm(next);
      scheduleAutosave.markDirty(input);
    },
    [scheduleAutosave, scheduleFormRef, setScheduleForm],
  );

  const { workspace } = useWorkspace();
  const draft = useMemo(
    () => [forms.form, forms.scheduleForm, forms.loaded],
    [forms.form, forms.scheduleForm, forms.loaded],
  );
  const validate = useConflictReload({ scope: workspace.id, draft });
  const reloadTemplate = () => {
    if (forms.loaded === null) return;
    const { id } = forms.loaded;
    validate(
      (store) => readTemplate(store, workspace.id, id, "serverOnly"),
      (raw) => {
        const record = decodeTemplate(raw);
        if (record === null) return;
        hydrate(record);
        remote.set(raw);
        actions.clearErrors();
        templateAutosave.markReloaded();
        scheduleAutosave.markReloaded();
      },
    );
  };

  return { onTemplateFieldChange, onScheduleFieldChange, reloadTemplate };
}

const readTemplate = (
  store: LocalStoreShape,
  workspaceId: WorkspaceId,
  templateId: TemplateId,
  policy: "cacheFirst" | "serverOnly",
) =>
  store
    .lookup({ kind: "templates", workspaceId, policy })
    .pipe(
      Effect.flatMap((templates) =>
        Effect.fromOption(
          Arr.findFirst(templates, (template) => template["id"] === templateId),
        ).pipe(Effect.mapError(() => UiError.unexpected())),
      ),
    );

function useTemplateDetails(workspaceId: WorkspaceId, templateId: TemplateId | null) {
  const query = useMemo(() => {
    if (templateId === null) return null;
    return (store: LocalStoreShape) => readTemplate(store, workspaceId, templateId, "cacheFirst");
  }, [workspaceId, templateId]);
  const remote = useScopedStoreRemote({
    call: query,
    workspaceId,
    collections: [],
  });
  const ready = remote.state._tag === "Ready" ? remote.state.value : null;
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

function useTemplateForms(observed: TemplateViewData | null) {
  const [form, setForm] = useState(emptyTemplateForm);
  const [scheduleForm, setScheduleForm] = useState(() =>
    scheduleFormFromView(null, "invoice", todayIsoDate()),
  );
  const formRef = useRef(form);
  formRef.current = form;
  const scheduleFormRef = useRef(scheduleForm);
  scheduleFormRef.current = scheduleForm;
  const [loaded, setLoaded] = useState<TemplateViewData | null>(null);
  const [conflict, setConflict] = useState(false);

  const hydrate = useCallback((record: TemplateViewData) => {
    formRef.current = templateFormFromView(record);
    scheduleFormRef.current = scheduleFormFromView(record.schedule, record.kind, todayIsoDate());
    setForm(formRef.current);
    setScheduleForm(scheduleFormRef.current);
    setLoaded(record);
    setConflict(false);
  }, []);

  // A background lookup may warn about newer data, but cannot rebase either draft.
  useEffect(() => {
    if (observed === null) return;
    if (loaded === null) hydrate(observed);
    else if (observed.revision > loaded.revision) setConflict(true);
  }, [hydrate, loaded, observed]);

  return {
    form,
    formRef,
    setForm,
    scheduleForm,
    scheduleFormRef,
    setScheduleForm,
    loaded,
    setLoaded,
    hydrate,
    conflict,
    setConflict,
  };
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
