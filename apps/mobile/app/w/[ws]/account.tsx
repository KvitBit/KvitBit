import { router, useLocalSearchParams } from "expo-router";
import { AccountScreen } from "../../../src/features/account/account-screen";
import { parseAccountTab } from "../../../src/features/account/account-tab";
import { param } from "../../../src/navigation/routes";

export default function WorkspaceAccountRoute() {
  const { tab } = useLocalSearchParams<{ tab?: string | string[] }>();
  return (
    <AccountScreen
      inWorkspace
      tab={parseAccountTab(param(tab))}
      onTabChange={(next) => router.setParams({ tab: next })}
    />
  );
}
