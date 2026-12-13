import type { TemplateId } from "@kvitbit/domain/contract";
import { useState } from "react";
import {
  decodeTemplate,
  type ScheduleFormState,
  type TemplateViewData,
  type templateFormFromView,
} from "./model";
import { useTemplateActions } from "./template-actions";
import { useTemplateFormSession } from "./template-form-session";

export interface TemplateFormActionsProbeState {
  readonly forms: ReturnType<typeof useTemplateFormSession>;
  readonly actions: ReturnType<typeof useTemplateActions>;
}

export function TemplateActionsProbe({
  templateId,
  loaded,
  formRef,
  scheduleFormRef,
  sink,
}: {
  readonly templateId: TemplateId | null;
  readonly loaded: NonNullable<ReturnType<typeof decodeTemplate>>;
  readonly formRef: { readonly current: ReturnType<typeof templateFormFromView> };
  readonly scheduleFormRef: { readonly current: ScheduleFormState };
  readonly sink: (value: ReturnType<typeof useTemplateActions>) => void;
}) {
  const [currentLoaded, setCurrentLoaded] = useState(loaded);
  sink(
    useTemplateActions({
      templateId,
      loaded: currentLoaded,
      remote: {
        set: (next) => {
          const decoded = decodeTemplate(next);
          if (decoded !== null) setCurrentLoaded(decoded);
        },
        conflict: () => undefined,
      },
      form: formRef.current,
      formRef,
      scheduleFormRef,
    }),
  );
  return null;
}

export function TemplateFormActionsProbe({
  templateId,
  loaded,
  sink,
}: {
  readonly templateId: TemplateId;
  readonly loaded: TemplateViewData;
  readonly sink: (value: TemplateFormActionsProbeState) => void;
}) {
  const forms = useTemplateFormSession(loaded);
  const actions = useTemplateActions({
    templateId,
    loaded: forms.baseLoaded ?? loaded,
    loadedRef: forms.baseRef,
    settleTemplate: forms.settleTemplate,
    remote: { set: () => undefined, conflict: () => undefined },
    form: forms.form,
    formRef: forms.formRef,
    scheduleFormRef: forms.scheduleFormRef,
  });
  sink({ forms, actions });
  return null;
}
