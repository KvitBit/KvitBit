import { useLocalSearchParams } from "expo-router";
import { AccountScreen } from "../../../../src/features/account/account-screen";
import { parseAccountTab } from "../../../../src/features/account/account-tab";
import { NotificationPreferences } from "../../../../src/features/notifications/notification-preferences";
import { param } from "../../../../src/navigation/routes";

export default function WorkspaceAccountTabRoute() {
  const { tab } = useLocalSearchParams<{ tab?: string | string[] }>();
  return (
    <AccountScreen
      tab={parseAccountTab(param(tab))}
      notificationsPanel={<NotificationPreferences />}
    />
  );
}
