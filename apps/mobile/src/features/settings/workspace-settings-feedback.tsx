import { useI18n } from "../../i18n/i18n-provider";
import { Banner } from "../../ui";
import type { FormErrorState } from "./settings-feedback";

export function WorkspaceSettingsFeedback({
  editable,
  error,
  onReload,
}: {
  readonly editable: boolean;
  readonly error: FormErrorState;
  readonly onReload: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {editable ? null : <Banner text={t("settings.readOnly")} tone="info" />}
      {error.banner === null ? null : (
        <Banner
          text={error.banner}
          tone="error"
          {...(error.staleRevision
            ? { action: { label: t("common.action.reload"), onPress: onReload } }
            : {})}
        />
      )}
    </>
  );
}
