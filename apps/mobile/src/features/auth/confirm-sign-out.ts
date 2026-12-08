import * as Effect from "effect/Effect";
import { useI18n } from "../../i18n/i18n-provider";
import { useOverlay } from "../../ui";

/** Asks before signing out of this device; the Effect yields whether the user confirmed. */
export function useConfirmSignOut(): () => Effect.Effect<boolean> {
  const { t, local } = useI18n();
  const overlay = useOverlay();
  return () =>
    Effect.promise(() =>
      overlay.confirm({
        title: t("common.action.signOut"),
        body: local({
          cs: "Opravdu se chcete odhlásit z tohoto zařízení?",
          en: "Are you sure you want to sign out on this device?",
          pl: "Czy na pewno chcesz wylogować się na tym urządzeniu?",
          sk: "Naozaj sa chcete odhlásiť z tohto zariadenia?",
          uk: "Ви справді хочете вийти на цьому пристрої?",
          vi: "Bạn có chắc muốn đăng xuất trên thiết bị này không?",
        }),
        confirmLabel: t("common.action.signOut"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
}
