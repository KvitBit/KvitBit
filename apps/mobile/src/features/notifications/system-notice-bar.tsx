/**
 * Operator System Notices above every screen. A dismissal lasts for this app session and is keyed
 * by `systemNoticeKey`, so a changed text shows again.
 */

import type { Localized } from "@kvitbit/domain/contract";
import type { BackfillStatus, SyncStatus } from "@kvitbit/ui-port/local";
import {
  systemNoticeKey,
  systemNoticeText,
  visibleSystemNotices,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi } from "../../runtime/api-runtime";
import { Banner } from "../../ui";
import { useWindowInsets, WindowInsetsProvider } from "../../ui/safe-area";
import { space } from "../../ui/tokens";
import { noticeTone } from "./model";
import { useNotifications } from "./notifications-context";
import { useSystemNotices } from "./use-system-notices";

type Notice = Parameters<typeof systemNoticeKey>[0];

export function SystemNoticeBarView(props: {
  readonly notices: ReadonlyArray<Notice>;
  readonly onDismiss: (key: string) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <View accessibilityLabel={t("notifications.systemNotice.label")} style={{ gap: space.sm }}>
      {Arr.map(props.notices, (notice) => {
        const key = systemNoticeKey(notice);
        return (
          <Banner
            key={key}
            tone={noticeTone(notice.severity)}
            text={systemNoticeText({ notice, locale })}
            {...(notice.dismissible
              ? {
                  action: {
                    label: t("notifications.systemNotice.dismiss"),
                    onPress: () => props.onDismiss(key),
                  },
                }
              : {})}
          />
        );
      })}
    </View>
  );
}

/** Puts visible notices above `children`, which then start below the status bar inset. */
export function SystemNoticeFrame(props: { readonly children: ReactNode }) {
  const { signedIn, dismissed, dismiss } = useNotifications();
  const { subscribeStatus } = useApi();
  const [backfill, setBackfill] = useState<SyncStatus["backfill"]>();
  useEffect(() => {
    setBackfill(undefined);
    if (!signedIn) return;
    return subscribeStatus((status) => setBackfill(status.backfill));
  }, [signedIn, subscribeStatus]);
  const notices = visibleSystemNotices({ notices: useSystemNotices({ signedIn }), dismissed });
  return (
    <SystemNoticeFrameView
      notices={notices}
      backfill={signedIn ? backfill : undefined}
      onDismiss={dismiss}
    >
      {props.children}
    </SystemNoticeFrameView>
  );
}

export function SystemNoticeFrameView(props: {
  readonly notices: ReadonlyArray<Notice>;
  readonly backfill?: BackfillStatus | undefined;
  readonly onDismiss: (key: string) => void;
  readonly children: ReactNode;
}) {
  const { local } = useI18n();
  const insets = useSafeAreaInsets();
  const windowInsets = useWindowInsets();
  const inner = useMemo(() => ({ ...insets, top: 0 }), [insets]);
  const backfillMessage = backfillText(props.backfill, local);
  const hasNotices = props.notices.length > 0 || backfillMessage !== null;
  return (
    <View className="flex-1 bg-surface">
      <View
        style={
          hasNotices
            ? {
                paddingTop: insets.top + space.sm,
                paddingLeft: insets.left + space.lg,
                paddingRight: insets.right + space.lg,
              }
            : { display: "none" }
        }
      >
        {backfillMessage !== null && <Banner tone="warning" text={backfillMessage} />}
        {props.notices.length > 0 && (
          <SystemNoticeBarView notices={props.notices} onDismiss={props.onDismiss} />
        )}
      </View>
      {/* Modals below still cover the whole window, status bar included. */}
      <WindowInsetsProvider value={windowInsets}>
        <SafeAreaInsetsContext.Provider value={hasNotices ? inner : insets}>
          <View className="flex-1">{props.children}</View>
        </SafeAreaInsetsContext.Provider>
      </WindowInsetsProvider>
    </View>
  );
}

const backfillText = (
  status: BackfillStatus | undefined,
  resolve: (copy: Localized<string>) => string,
): string | null => {
  if (status === undefined || status === "complete") return null;
  return resolve(backfillCopy(status));
};

const backfillCopy = (status: Exclude<BackfillStatus, "complete">) => {
  switch (status) {
    case "incomplete":
      return {
        cs: "Offline data se stále načítají. Starší záznamy ještě nemusí být dostupné.",
        en: "Offline data is still loading. Older records may not be available yet.",
        pl: "Dane offline są nadal pobierane. Starsze rekordy mogą być jeszcze niedostępne.",
        sk: "Offline údaje sa stále načítavajú. Staršie záznamy ešte nemusia byť dostupné.",
        uk: "Офлайн-дані ще завантажуються. Старіші записи поки можуть бути недоступні.",
        vi: "Dữ liệu ngoại tuyến vẫn đang tải. Có thể chưa mở được các bản ghi cũ.",
      };
    case "interrupted":
      return {
        cs: "Načítání offline dat bylo přerušeno. Starší záznamy nemusí být dostupné.",
        en: "Offline data loading was interrupted. Older records may be unavailable.",
        pl: "Pobieranie danych offline zostało przerwane. Starsze rekordy mogą być niedostępne.",
        sk: "Načítanie offline údajov bolo prerušené. Staršie záznamy nemusia byť dostupné.",
        uk: "Завантаження офлайн-даних перервано. Старіші записи можуть бути недоступні.",
        vi: "Tải dữ liệu ngoại tuyến đã bị gián đoạn. Có thể không mở được các bản ghi cũ.",
      };
    case "quota":
      return {
        cs: "Offline data nejsou úplná, protože v zařízení došlo místo.",
        en: "Offline data is incomplete because device storage is full.",
        pl: "Dane offline są niekompletne, ponieważ zabrakło miejsca na urządzeniu.",
        sk: "Offline údaje nie sú úplné, pretože v zariadení došlo miesto.",
        uk: "Офлайн-дані неповні, бо на пристрої закінчилося місце.",
        vi: "Dữ liệu ngoại tuyến chưa đầy đủ vì thiết bị đã hết dung lượng.",
      };
    case "denied":
      return {
        cs: "Offline data nejsou úplná, protože se změnil přístup k pracovnímu prostoru.",
        en: "Offline data is incomplete because workspace access changed.",
        pl: "Dane offline są niekompletne, ponieważ zmienił się dostęp do obszaru roboczego.",
        sk: "Offline údaje nie sú úplné, pretože sa zmenil prístup k pracovnému priestoru.",
        uk: "Офлайн-дані неповні, бо змінився доступ до робочого простору.",
        vi: "Dữ liệu ngoại tuyến chưa đầy đủ vì quyền truy cập không gian làm việc đã thay đổi.",
      };
  }
};
