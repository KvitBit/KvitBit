import { bellLabel, unreadBadge } from "@kvitbit/ui-port/view-models";
import { router, useFocusEffect } from "expo-router";
import { Bell } from "lucide-react-native";
import { useCallback } from "react";
import { Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Icon, Text } from "../../ui";
import { INBOX_HREF } from "./model";
import { useNotifications } from "./notifications-context";

export function NotificationBellView(props: {
  readonly count: number;
  readonly onPress: () => void;
}) {
  const { text } = useI18n();
  const badge = unreadBadge(props.count);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={text(bellLabel(props.count))}
      onPress={props.onPress}
      hitSlop={4}
      className="h-12 w-12 items-center justify-center active:opacity-60"
    >
      <Icon icon={Bell} />
      {badge === undefined ? null : (
        <View className="absolute top-1 right-0 min-w-5 items-center rounded-full bg-error px-1">
          <Text variant="labelSmall" color="onError">
            {badge}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

/** Header bell; refetches the unread count whenever its screen gains focus. */
export function NotificationBell() {
  const { signedIn, unread, refreshUnread } = useNotifications();
  useFocusEffect(
    useCallback(() => {
      refreshUnread();
    }, [refreshUnread]),
  );
  if (!signedIn) return null;
  return <NotificationBellView count={unread} onPress={() => router.push(INBOX_HREF)} />;
}
