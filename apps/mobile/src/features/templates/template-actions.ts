import {
  IsoDate,
  type TemplateId,
  type TemplateInput,
  type TemplateView,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import {
  type ApiResult,
  describeError,
  idempotencyHeaders,
  ifMatchHeaders,
  UiError,
} from "@kvitbit/ui-port/api";
import { aggregateKey, type LocalStoreService, OutboxReducer } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { useCallback, useMemo, useRef, useState } from "react";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import type { RemoteHandle } from "../../runtime/api-runtime";
import { type ApiRunner, useApi, useScopedStoreRemote } from "../../runtime/api-runtime";
import {
  isRequestIntentExpired,
  requestIntentReconciliationCopy,
  runRequestIntent,
} from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import { type Overlay, useOverlay } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { requestOwner } from "../request-owner";
import { queueableWrite } from "../shared/queueable-write";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  type WriteAdapter,
} from "../shared/use-autosave";
import { runFeatureEffect } from "../ui-effect";
import {
  buildScheduleEvery,
  buildTemplateInput,
  decodeTemplate,
  type ScheduleFormState,
  type TemplateFormState,
  type TemplateViewData,
} from "./model";

interface TemplateActionContext {
  readonly api: ApiRunner;
  readonly workspace: WorkspaceSummary;
  readonly i18n: I18n;
  readonly overlay: Overlay;
  readonly setError: (message: string | null) => void;
  readonly setSaving: (saving: boolean) => void;
  readonly setActionBusy: (busy: boolean) => void;
  readonly remote: Pick<RemoteHandle<TemplateView>, "set"> & { readonly conflict: () => void };
  readonly onQueued?: ((settled: TemplateSettlementState) => void) | undefined;
  readonly settleTemplate: TemplateSettlement;
}

interface TemplateSettlementState {
  readonly body: boolean;
  readonly schedule: boolean;
}

type TemplateSettlement = (template: TemplateViewData, settled: TemplateSettlementState) => void;

const showFailure = (ctx: TemplateActionContext, error: UiError) =>
  ctx.setError(ctx.i18n.text(describeError(error).text));

const showIntentFailure = (ctx: TemplateActionContext, error: UiError) => {
  if (isRequestIntentExpired(error)) {
    ctx.setError(ctx.i18n.local(requestIntentReconciliationCopy));
    return;
  }
  showFailure(ctx, error);
};

type TemplateReceipt =
  | { readonly _tag: "Confirmed"; readonly value: TemplateView }
  | { readonly _tag: "Queued"; readonly intent: { readonly id: string } };

const finishUpdate = (
  ctx: TemplateActionContext,
  result: ApiResult<TemplateReceipt>,
  settled: TemplateSettlementState,
) => {
  if (result._tag === "Ok") {
    if (result.value._tag === "Queued") {
      ctx.onQueued?.(settled);
      ctx.overlay.toast(ctx.i18n.t("common.state.waitingToSync"));
      return;
    }
    const updated = decodeTemplate(result.value.value);
    if (updated !== null) ctx.settleTemplate(updated, settled);
    ctx.remote.set(result.value.value);
    ctx.overlay.toast(ctx.i18n.t("common.toast.saved"));
    return;
  }
  const view = describeError(result.error);
  if (view.staleRevision) ctx.remote.conflict();
  else ctx.setError(ctx.i18n.text(view.text));
};

const createTemplate = Effect.fn("MobileTemplates.create")(function* (
  ctx: TemplateActionContext,
  owner: string,
  input: TemplateInput,
) {
  const result = yield* Effect.promise(() =>
    runRequestIntent(owner, "templates/create", input, (key) =>
      ctx.api.store((store) =>
        store
          .write("templates.create", {
            workspaceId: ctx.workspace.id,
            requestKey: key,
            payload: input,
          })
          .pipe(Effect.flatMap(queueableWrite)),
      ),
    ),
  );
  ctx.setSaving(false);
  if (result._tag === "Err") {
    showIntentFailure(ctx, result.error);
    return;
  }
  if (result.value._tag === "Queued") {
    ctx.overlay.toast(ctx.i18n.t("common.state.waitingToSync"));
    navigate({ _tag: "Templates", ws: ctx.workspace.slug }, { replace: true });
    return;
  }
  const created = decodeTemplate(result.value.value);
  if (created === null) {
    ctx.setError(ctx.i18n.t("error.unknown"));
    return;
  }
  ctx.overlay.toast(ctx.i18n.t("common.toast.saved"));
  navigate(
    { _tag: "Template", ws: ctx.workspace.slug, id: created.id, tab: "template" },
    { replace: true },
  );
});

interface ExistingTemplate {
  readonly templateId: TemplateId;
  readonly loaded: TemplateViewData;
}

const updateTemplate = Effect.fn("MobileTemplates.update")(function* (
  ctx: TemplateActionContext,
  { templateId, loaded }: ExistingTemplate,
  payload: TemplateInput,
  formRef: { readonly current: TemplateFormState },
) {
  const result = yield* Effect.promise(() =>
    writeBody(ctx.api, ctx.workspace.id, { templateId, loaded }, payload),
  );
  ctx.setSaving(false);
  finishUpdate(ctx, result, {
    body: Equal.equals(buildTemplateInput(formRef.current).input, payload),
    schedule: false,
  });
});

const issueFromTemplate = Effect.fn("MobileTemplates.use")(function* (
  ctx: TemplateActionContext,
  owner: string,
  templateId: TemplateId,
) {
  ctx.setError(null);
  ctx.setActionBusy(true);
  const payload = { as: "issued" as const };
  const result = yield* Effect.promise(() =>
    runRequestIntent(owner, `templates/use/${templateId}`, payload, (key) =>
      ctx.api.run((client) =>
        client.templates.use({
          params: { workspaceId: ctx.workspace.id, templateId },
          headers: idempotencyHeaders(key),
          payload,
        }),
      ),
    ),
  );
  ctx.setActionBusy(false);
  if (result._tag === "Err") {
    showIntentFailure(ctx, result.error);
    return;
  }
  ctx.overlay.toast(
    ctx.i18n.local({
      cs: "Doklad vystaven",
      en: "Document issued",
      pl: "Wystawiono dokument",
      sk: "Doklad vystavený",
      uk: "Документ виставлено",
      vi: "Đã phát hành chứng từ",
    }),
  );
  navigate({ _tag: "Document", ws: ctx.workspace.slug, id: result.value.id, tab: "preview" });
});

const archiveTemplate = Effect.fn("MobileTemplates.archive")(function* (
  ctx: TemplateActionContext,
  { templateId, loaded }: ExistingTemplate,
) {
  const { t } = ctx.i18n;
  const confirmed = yield* Effect.promise(() =>
    ctx.overlay.confirm({
      title: `${t("common.action.archive")} ${loaded.name}?`,
      confirmLabel: t("common.action.archive"),
      cancelLabel: t("common.action.cancel"),
      destructive: true,
    }),
  );
  if (!confirmed) return;
  const result = yield* Effect.promise(() =>
    ctx.api.run((client) =>
      client.templates.archive({ params: { workspaceId: ctx.workspace.id, templateId } }),
    ),
  );
  if (result._tag === "Err") {
    showFailure(ctx, result.error);
    return;
  }
  ctx.overlay.toast(t("common.toast.archived", { name: loaded.name }));
  navigate({ _tag: "Templates", ws: ctx.workspace.slug }, { replace: true });
});

const parseSchedulePayload = (form: ScheduleFormState) => {
  const every = buildScheduleEvery(form.unit, form.count);
  if (every === null) return null;
  const start = Schema.decodeOption(IsoDate)(Str.trim(form.startOn));
  if (start._tag === "None") return null;
  const endRaw = Str.trim(form.endOn);
  const end = Schema.decodeOption(IsoDate)(endRaw);
  if (endRaw !== "" && end._tag === "None") return null;
  return {
    every,
    startOn: start.value,
    endOn: Option.getOrUndefined(end),
    issueAs: form.issueAs,
    autoSend: form.autoSend,
  };
};

type SchedulePayload = NonNullable<ReturnType<typeof parseSchedulePayload>>;

const removeSchedule = Effect.fn("MobileTemplates.removeSchedule")(function* (
  ctx: TemplateActionContext,
  { templateId, loaded }: ExistingTemplate,
) {
  const { t } = ctx.i18n;
  const confirmed = yield* Effect.promise(() =>
    ctx.overlay.confirm({
      title: t("templates.schedule.detach"),
      confirmLabel: t("common.action.confirm"),
      cancelLabel: t("common.action.cancel"),
      destructive: true,
    }),
  );
  if (!confirmed) return;
  ctx.setActionBusy(true);
  const result = yield* Effect.promise(() =>
    ctx.api.store((store) =>
      store
        .write("templates.removeSchedule", {
          workspaceId: ctx.workspace.id,
          templateId,
          expectedRevision: loaded.revision,
        })
        .pipe(Effect.flatMap(queueableWrite)),
    ),
  );
  ctx.setActionBusy(false);
  finishUpdate(ctx, result, { body: false, schedule: true });
});

const resumeSchedule = Effect.fn("MobileTemplates.resumeSchedule")(function* (
  ctx: TemplateActionContext,
  { templateId, loaded }: ExistingTemplate,
) {
  ctx.setActionBusy(true);
  const result = yield* Effect.promise(() =>
    ctx.api.run((client) =>
      client.templates.resume({ params: { workspaceId: ctx.workspace.id, templateId } }),
    ),
  );
  ctx.setActionBusy(false);
  if (result._tag === "Err") {
    showFailure(ctx, result.error);
    return;
  }
  // Resume has no If-Match. Only adopt its revision if it changed no editable fields.
  const resumed = decodeTemplate(result.value);
  const schedule = { ...loaded.schedule, paused: false, pausedReason: null, pausedError: null };
  if (
    resumed !== null &&
    Equal.equals({ ...loaded, revision: resumed.revision, schedule }, resumed)
  ) {
    ctx.settleTemplate(resumed, { body: false, schedule: false });
    ctx.remote.set(result.value);
  } else {
    ctx.remote.conflict();
  }
  ctx.overlay.toast(ctx.i18n.t("templates.runs.resumed"));
});

interface DraftSave {
  readonly owner: string | null;
  readonly saving: boolean;
  readonly form: TemplateFormState;
  readonly templateId: TemplateId | null;
  readonly existing: ExistingTemplate | null;
  readonly setFieldErrors: (errors: Readonly<Record<string, string>>) => void;
  readonly formRef: { readonly current: TemplateFormState };
}

const saveTemplate = Effect.fn("MobileTemplates.save")(function* (
  ctx: TemplateActionContext,
  { owner, saving, form, templateId, existing, setFieldErrors, formRef }: DraftSave,
) {
  if (owner === null || saving) return;
  ctx.setError(null);
  const { input, errors } = buildTemplateInput(form);
  setFieldErrors(errors);
  if (input === null) return;
  ctx.setSaving(true);
  if (templateId === null) return yield* createTemplate(ctx, owner, input);
  if (existing !== null) return yield* updateTemplate(ctx, existing, input, formRef);
  ctx.setSaving(false);
});

const existingTemplate = (
  templateId: TemplateId | null,
  loaded: TemplateViewData | null,
): ExistingTemplate | null =>
  templateId === null || loaded === null ? null : { templateId, loaded };

const fieldErrorMessage = (i18n: I18n, code: string | undefined): string | null => {
  if (code === undefined) return null;
  if (code === "required") return i18n.t("common.state.required");
  if (code === "invalid_days")
    return i18n.local({
      cs: "0 až 365 dní",
      en: "0 to 365 days",
      pl: "Od 0 do 365 dni",
      sk: "0 až 365 dní",
      uk: "Від 0 до 365 днів",
      vi: "Từ 0 đến 365 ngày",
    });
  if (code === "invalid_number")
    return i18n.local({
      cs: "Neplatné číslo",
      en: "Invalid number",
      pl: "Nieprawidłowa liczba",
      sk: "Neplatné číslo",
      uk: "Некоректне число",
      vi: "Số không hợp lệ",
    });
  return code;
};

const dispatchTemplateEdits = (
  ctx: TemplateActionContext,
  details: DraftSave,
  actionBusy: boolean,
) => ({
  save: () => {
    runFeatureEffect(saveTemplate(ctx, details));
  },
  use: (as: "draft" | "issued") => {
    if (details.templateId === null || details.owner === null || actionBusy) return;
    if (as === "draft") {
      if (details.existing === null) return;
      navigate({
        _tag: "DocumentNew",
        ws: ctx.workspace.slug,
        kind: details.existing.loaded.kind,
        from: { _tag: "Template", id: details.templateId },
      });
      return;
    }
    runFeatureEffect(issueFromTemplate(ctx, details.owner, details.templateId));
  },
  archive: () => {
    if (details.existing === null) return;
    runFeatureEffect(archiveTemplate(ctx, details.existing));
  },
});

const dispatchScheduleEdits = (ctx: TemplateActionContext, existing: ExistingTemplate | null) => ({
  removeSchedule: () => {
    if (existing === null) return;
    runFeatureEffect(removeSchedule(ctx, existing));
  },
  resumeSchedule: () => {
    if (existing === null) return;
    runFeatureEffect(resumeSchedule(ctx, existing));
  },
});

const useRequestOwner = (apiOrigin: string, workspaceId: WorkspaceSummary["id"]) => {
  const { state } = useSession();
  return state.status === "signed-in"
    ? requestOwner([apiOrigin, state.user.id, workspaceId])
    : null;
};

function useTemplateBodyAutosave(params: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceSummary["id"];
  readonly templateId: TemplateId | null;
  readonly pending: ReturnType<typeof useTemplatePending>;
  readonly loadedRef: { current: TemplateViewData | null };
  readonly formRef: { readonly current: TemplateFormState };
  readonly remote: TemplateActionContext["remote"];
  readonly onQueued?: ((settled: TemplateSettlementState) => void) | undefined;
  readonly settleTemplate: TemplateSettlement;
  readonly setFieldErrors: (errors: Readonly<Record<string, string>>) => void;
}) {
  const {
    api,
    workspaceId,
    templateId,
    loadedRef,
    formRef,
    remote,
    settleTemplate,
    onQueued,
    setFieldErrors,
  } = params;
  const adapter = useMemo<WriteAdapter<TemplateInput | null>>(
    () => ({
      write: (payload, isCurrent): Effect.Effect<AutosaveAdapterResult> =>
        Effect.gen(function* () {
          const loaded = loadedRef.current;
          if (templateId === null || loaded === null || payload === null) {
            return { _tag: "Failed", error: UiError.unexpected() };
          }
          const result = yield* Effect.promise(() =>
            writeBody(api, workspaceId, { templateId, loaded }, payload),
          );
          if (result._tag === "Err") return autosaveOutcomeFromError(result.error);
          const settled = {
            body: Equal.equals(buildTemplateInput(formRef.current).input, payload),
            schedule: false,
          };
          if (result.value._tag === "Queued") {
            if (isCurrent()) onQueued?.(settled);
            return { _tag: "Queued", intentId: result.value.intent.id };
          }
          const updated = decodeTemplate(result.value.value);
          if (updated !== null) settleTemplate(updated, settled);
          if (isCurrent()) remote.set(result.value.value);
          return { _tag: "Confirmed" };
        }),
    }),
    [api, formRef, loadedRef, onQueued, remote, settleTemplate, templateId, workspaceId],
  );

  return useAutosave<TemplateInput | null>({
    adapter,
    pending: params.pending,
    getPayload: () => buildTemplateInput(formRef.current).input,
    validate: (mounted) => {
      const { input, errors } = buildTemplateInput(formRef.current);
      if (mounted) setFieldErrors(errors);
      return { valid: input !== null };
    },
  });
}

function useTemplateScheduleAutosave(params: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceSummary["id"];
  readonly templateId: TemplateId | null;
  readonly loadedRef: { current: TemplateViewData | null };
  readonly scheduleFormRef: { readonly current: ScheduleFormState };
  readonly remote: TemplateActionContext["remote"];
  readonly settleTemplate: TemplateSettlement;
}) {
  const { api, workspaceId, templateId, loadedRef, scheduleFormRef, remote, settleTemplate } =
    params;
  const adapter = useMemo<WriteAdapter<SchedulePayload | null>>(
    () => ({
      write: (payload, isCurrent): Effect.Effect<AutosaveAdapterResult> =>
        Effect.gen(function* () {
          const loaded = loadedRef.current;
          if (templateId === null || loaded === null || payload === null) {
            return { _tag: "Failed", error: UiError.unexpected() };
          }
          const result = yield* Effect.promise(() =>
            api.run((client) =>
              client.templates.setSchedule({
                params: { workspaceId, templateId },
                headers: ifMatchHeaders(loaded.revision),
                payload,
              }),
            ),
          );
          if (result._tag === "Err") return autosaveOutcomeFromError(result.error);
          const updated = decodeTemplate(result.value);
          if (updated !== null) {
            settleTemplate(updated, {
              body: false,
              schedule: Equal.equals(parseSchedulePayload(scheduleFormRef.current), payload),
            });
          }
          if (isCurrent()) remote.set(result.value);
          return { _tag: "Confirmed" };
        }),
    }),
    [api, loadedRef, remote, scheduleFormRef, settleTemplate, templateId, workspaceId],
  );

  return useAutosave<SchedulePayload | null>({
    adapter,
    getPayload: () => parseSchedulePayload(scheduleFormRef.current),
    validate: () => ({ valid: parseSchedulePayload(scheduleFormRef.current) !== null }),
  });
}

export function useTemplateActions({
  templateId,
  loaded,
  remote,
  form,
  formRef,
  scheduleFormRef,
  loadedRef: sharedLoadedRef,
  settleTemplate: settleTemplateForms,
  onQueued,
}: {
  readonly templateId: TemplateId | null;
  readonly loaded: TemplateViewData | null;
  readonly remote: TemplateActionContext["remote"];
  readonly form: TemplateFormState;
  readonly formRef: { readonly current: TemplateFormState };
  readonly scheduleFormRef: { readonly current: ScheduleFormState };
  readonly loadedRef?: { current: TemplateViewData | null };
  readonly settleTemplate?: TemplateSettlement;
  readonly onQueued?: TemplateActionContext["onQueued"];
}) {
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();
  const { workspace } = useWorkspace();
  const owner = useRequestOwner(api.origin, workspace.id);
  const [bannerError, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const internalLoadedRef = useRef(loaded);
  const loadedRef = sharedLoadedRef ?? internalLoadedRef;
  loadedRef.current = loaded;
  const settleTemplate = useCallback<TemplateSettlement>(
    (template, settled) => {
      loadedRef.current = template;
      settleTemplateForms?.(template, settled);
    },
    [loadedRef, settleTemplateForms],
  );

  const ctx = {
    api,
    workspace,
    i18n,
    overlay,
    remote,
    setError,
    setSaving,
    setActionBusy,
    onQueued,
    settleTemplate,
  };
  const existing = existingTemplate(templateId, loaded);
  const pending = useTemplatePending(workspace.id, templateId);
  const templateAutosave = useTemplateBodyAutosave({
    api,
    workspaceId: workspace.id,
    pending,
    templateId,
    loadedRef,
    formRef,
    remote,
    settleTemplate,
    onQueued,
    setFieldErrors,
  });
  const scheduleAutosave = useTemplateScheduleAutosave({
    api,
    workspaceId: workspace.id,
    templateId,
    loadedRef,
    scheduleFormRef,
    remote,
    settleTemplate,
  });

  return {
    bannerError,
    pending: pending !== undefined && pending.length > 0,
    removing: Arr.some(pending ?? [], (row) => row.removing),
    clearErrors: () => {
      setError(null);
      setFieldErrors({});
    },
    saving,
    actionBusy,
    templateAutosave,
    scheduleAutosave,
    errMsg: (key: string) => fieldErrorMessage(i18n, fieldErrors[key]),
    ...dispatchTemplateEdits(
      ctx,
      { owner, saving, form, templateId, existing, setFieldErrors, formRef },
      actionBusy,
    ),
    ...dispatchScheduleEdits(ctx, existing),
  };
}

function writeBody(
  api: ApiRunner,
  workspaceId: WorkspaceSummary["id"],
  { templateId, loaded }: ExistingTemplate,
  payload: TemplateInput,
): Promise<ApiResult<TemplateReceipt>> {
  if (loaded.hasSchedule) {
    return api.run((client) =>
      client.templates
        .update({
          params: { workspaceId, templateId },
          headers: ifMatchHeaders(loaded.revision),
          payload,
        })
        .pipe(Effect.map((value) => ({ _tag: "Confirmed" as const, value }))),
    );
  }
  return api.store((store) =>
    store
      .write("templates.update", {
        workspaceId,
        templateId,
        expectedRevision: loaded.revision,
        payload,
      })
      .pipe(Effect.flatMap(queueableWrite)),
  );
}

function useTemplatePending(workspaceId: WorkspaceSummary["id"], templateId: TemplateId | null) {
  const { state } = useScopedStoreRemote({
    workspaceId,
    collections: [],
    call: useCallback(
      (store: LocalStoreService) => store.outbox({ _tag: "Workspace", workspaceId }),
      [workspaceId],
    ),
  });
  const rows = state._tag === "Ready" ? state.value : undefined;
  return useMemo(() => {
    if (rows === undefined || templateId === null) return;
    return Arr.flatMap(rows, (row) =>
      row.aggregate === aggregateKey.template(templateId)
        ? [
            {
              removing: row.kind === "templates.removeSchedule",
              intentId: row.id,
              attention: OutboxReducer.needsAttention(row),
            },
          ]
        : [],
    );
  }, [rows, templateId]);
}
