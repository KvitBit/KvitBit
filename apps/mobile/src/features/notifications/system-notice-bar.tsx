/**
 * Operator System Notices above every screen. A dismissal lasts for this app session and is keyed
 * by `systemNoticeKey`, so a changed text shows again.
 */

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
import type { I18n } from "../../i18n/i18n-context";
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
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const windowInsets = useWindowInsets();
  const inner = useMemo(() => ({ ...insets, top: 0 }), [insets]);
  const backfillMessage = backfillText(props.backfill, t);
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

const backfillText = (status: BackfillStatus | undefined, t: I18n["t"]): string | null => {
  if (status === undefined || status === "incomplete" || status === "complete") return null;
  switch (status) {
    case "interrupted":
      return t("mobile.sync.backfillInterrupted");
    case "quota":
      return t("mobile.sync.backfillQuota");
    case "denied":
      return t("mobile.sync.backfillDenied");
  }
};
