import type { TemplateId } from "@kvitbit/domain/contract";
import { useState } from "react";
import { decodeTemplate, type ScheduleFormState, type templateFormFromView } from "./model";
import { useTemplateActions } from "./template-actions";

export function TemplateActionsProbe({
  templateId,
  loaded,
  formRef,
  scheduleFormRef,
  sink,
}: {
  readonly templateId: TemplateId;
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
