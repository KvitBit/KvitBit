import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { todayIsoDate } from "../expenses/model";
import {
  emptyTemplateForm,
  type ScheduleFormState,
  scheduleFormFromView,
  type TemplateFormState,
  type TemplateViewData,
  templateFormFromView,
} from "./model";

interface TemplateFormDirty {
  body: boolean;
  schedule: boolean;
}

interface TemplateFormRefs {
  readonly form: { current: TemplateFormState };
  readonly schedule: { current: ScheduleFormState };
  readonly dirty: { current: TemplateFormDirty };
}

interface TemplateFormSetters {
  readonly setForm: (form: TemplateFormState) => void;
  readonly setSchedule: (form: ScheduleFormState) => void;
  readonly setBase: (template: TemplateViewData) => void;
}

export interface TemplateFormSession {
  readonly form: TemplateFormState;
  readonly formRef: { current: TemplateFormState };
  readonly setForm: Dispatch<SetStateAction<TemplateFormState>>;
  readonly scheduleForm: ScheduleFormState;
  readonly scheduleFormRef: { current: ScheduleFormState };
  readonly setScheduleForm: Dispatch<SetStateAction<ScheduleFormState>>;
  readonly baseLoaded: TemplateViewData | null;
  readonly baseRef: { current: TemplateViewData | null };
  readonly settleTemplate: (
    template: TemplateViewData,
    settled: { readonly body: boolean; readonly schedule: boolean },
  ) => void;
  readonly markBodyDirty: () => void;
  readonly markScheduleDirty: () => void;
  readonly requestSync: () => void;
}

const isDirty = (dirty: TemplateFormDirty) => dirty.body || dirty.schedule;

const olderRevision = (base: TemplateViewData | null, incoming: TemplateViewData) =>
  base?.id === incoming.id && base.revision > incoming.revision;

const shouldSync = (initialized: boolean, forceSync: boolean, dirty: TemplateFormDirty) =>
  !initialized || forceSync || !isDirty(dirty);

const updateFromRemote = (
  template: TemplateViewData,
  refs: TemplateFormRefs,
  setters: TemplateFormSetters,
) => {
  const form = templateFormFromView(template);
  const schedule = scheduleFormFromView(template.schedule, template.kind, todayIsoDate());
  refs.dirty.current = { body: false, schedule: false };
  refs.form.current = form;
  refs.schedule.current = schedule;
  setters.setForm(form);
  setters.setSchedule(schedule);
  setters.setBase(template);
};

const acceptWrite = (
  template: TemplateViewData,
  settled: { readonly body: boolean; readonly schedule: boolean },
  refs: TemplateFormRefs,
  setters: TemplateFormSetters,
) => {
  if (settled.body) refs.dirty.current.body = false;
  if (settled.schedule) refs.dirty.current.schedule = false;
  const form = templateFormFromView(template);
  const schedule = scheduleFormFromView(template.schedule, template.kind, todayIsoDate());
  if (!refs.dirty.current.body) {
    refs.form.current = form;
    setters.setForm(form);
  }
  if (!refs.dirty.current.schedule) {
    refs.schedule.current = schedule;
    setters.setSchedule(schedule);
  }
  setters.setBase(template);
};

export function useTemplateFormSession(loaded: TemplateViewData | null): TemplateFormSession {
  const [form, setForm] = useState(emptyTemplateForm);
  const [scheduleForm, setScheduleForm] = useState(() =>
    scheduleFormFromView(null, "invoice", todayIsoDate()),
  );
  const [baseLoaded, setBaseLoaded] = useState<TemplateViewData | null>(null);
  const formRef = useRef(form);
  formRef.current = form;
  const scheduleFormRef = useRef(scheduleForm);
  scheduleFormRef.current = scheduleForm;
  const baseRef = useRef<TemplateViewData | null>(null);
  const initializedRef = useRef(false);
  const forceSyncRef = useRef(false);
  const dirtyRef = useRef<TemplateFormDirty>({ body: false, schedule: false });
  const setBase = useCallback((next: TemplateViewData) => {
    baseRef.current = next;
    setBaseLoaded(next);
  }, []);

  useEffect(() => {
    if (
      loaded === null ||
      olderRevision(baseRef.current, loaded) ||
      !shouldSync(initializedRef.current, forceSyncRef.current, dirtyRef.current)
    )
      return;
    updateFromRemote(
      loaded,
      { form: formRef, schedule: scheduleFormRef, dirty: dirtyRef },
      { setForm, setSchedule: setScheduleForm, setBase },
    );
    initializedRef.current = true;
    forceSyncRef.current = false;
  }, [loaded, setBase]);

  const settleTemplate = useCallback(
    (template: TemplateViewData, settled: { readonly body: boolean; readonly schedule: boolean }) =>
      acceptWrite(
        template,
        settled,
        { form: formRef, schedule: scheduleFormRef, dirty: dirtyRef },
        { setForm, setSchedule: setScheduleForm, setBase },
      ),
    [setBase],
  );
  const markBodyDirty = useCallback(() => {
    dirtyRef.current.body = true;
  }, []);
  const markScheduleDirty = useCallback(() => {
    dirtyRef.current.schedule = true;
  }, []);
  const requestSync = useCallback(() => {
    forceSyncRef.current = true;
  }, []);

  return {
    form,
    formRef,
    setForm,
    scheduleForm,
    scheduleFormRef,
    setScheduleForm,
    baseLoaded,
    baseRef,
    settleTemplate,
    markBodyDirty,
    markScheduleDirty,
    requestSync,
  };
}
