import * as Effect from "effect/Effect";
import { useI18n } from "../../i18n/i18n-provider";
import { useOverlay } from "../../ui";

/** Asks before signing out of this device; the Effect yields whether the user confirmed. */
export function useConfirmSignOut(): () => Effect.Effect<boolean> {
  const { t } = useI18n();
  const overlay = useOverlay();
  return () =>
    Effect.promise(() =>
      overlay.confirm({
        title: t("common.action.signOut"),
        body: t("mobile.shared.areYouSureYouWant"),
        confirmLabel: t("common.action.signOut"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
}
