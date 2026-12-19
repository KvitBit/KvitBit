import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { utcTodayIsoDate as todayIsoDate } from "../shared/dates";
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
  readonly markQueued: (settled: TemplateFormDirty) => void;
  readonly markBodyDirty: () => void;
  readonly markScheduleDirty: () => void;
  readonly conflict: boolean;
  readonly setConflict: (value: boolean) => void;
  readonly hydrate: (template: TemplateViewData) => void;
}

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
  const [conflict, setConflict] = useState(false);
  const dirtyRef = useRef<TemplateFormDirty>({ body: false, schedule: false });
  const setBase = useCallback((next: TemplateViewData) => {
    baseRef.current = next;
    setBaseLoaded(next);
  }, []);

  const hydrate = useCallback(
    (template: TemplateViewData) => {
      updateFromRemote(
        template,
        { form: formRef, schedule: scheduleFormRef, dirty: dirtyRef },
        { setForm, setSchedule: setScheduleForm, setBase },
      );
      setConflict(false);
    },
    [setBase],
  );

  useEffect(() => {
    if (loaded === null || loaded === baseLoaded || olderRevision(baseLoaded, loaded)) return;
    if (baseLoaded !== null && isDirty(dirtyRef.current)) {
      if (loaded.revision > baseLoaded.revision) setConflict(true);
      return;
    }
    hydrate(loaded);
  }, [loaded, baseLoaded, hydrate]);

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
    markQueued: (settled) => {
      if (settled.body) dirtyRef.current.body = false;
      if (settled.schedule) dirtyRef.current.schedule = false;
    },
    markBodyDirty,
    markScheduleDirty,
    conflict,
    setConflict,
    hydrate,
  };
}

const isDirty = (dirty: TemplateFormDirty) => dirty.body || dirty.schedule;

const olderRevision = (base: TemplateViewData | null, incoming: TemplateViewData) =>
  base?.id === incoming.id && base.revision > incoming.revision;
