/**
 * Operator System Notices above every screen. A dismissal lasts for this app session and is keyed
 * by `systemNoticeKey`, so a changed text shows again.
 */
import {
  systemNoticeKey,
  systemNoticeText,
  visibleSystemNotices,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { type ReactNode, useMemo } from "react";
import { View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../../i18n/i18n-provider";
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
  const notices = visibleSystemNotices({ notices: useSystemNotices({ signedIn }), dismissed });
  return (
    <SystemNoticeFrameView notices={notices} onDismiss={dismiss}>
      {props.children}
    </SystemNoticeFrameView>
  );
}

export function SystemNoticeFrameView(props: {
  readonly notices: ReadonlyArray<Notice>;
  readonly onDismiss: (key: string) => void;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const windowInsets = useWindowInsets();
  const inner = useMemo(() => ({ ...insets, top: 0 }), [insets]);
  if (props.notices.length === 0) return props.children;
  return (
    <View className="flex-1 bg-surface">
      <View
        style={{
          paddingTop: insets.top + space.sm,
          paddingLeft: insets.left + space.lg,
          paddingRight: insets.right + space.lg,
        }}
      >
        <SystemNoticeBarView notices={props.notices} onDismiss={props.onDismiss} />
      </View>
      {/* Modals below still cover the whole window, status bar included. */}
      <WindowInsetsProvider value={windowInsets}>
        <SafeAreaInsetsContext.Provider value={inner}>
          <View className="flex-1">{props.children}</View>
        </SafeAreaInsetsContext.Provider>
      </WindowInsetsProvider>
    </View>
  );
}
