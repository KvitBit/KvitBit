import { useLocalSearchParams } from "expo-router";
import { AccountIndexScreen, AccountScreen } from "../../../../src/features/account/account-screen";
import { parseAccountTab } from "../../../../src/features/account/account-tab";
import { param } from "../../../../src/navigation/routes";
import { useWorkspace } from "../../../../src/workspace/workspace-provider";

export default function WorkspaceAccountIndexRoute() {
  const { workspace } = useWorkspace();
  const { tab } = useLocalSearchParams<{ tab?: string | string[] }>();
  const rawTab = param(tab);
  if (rawTab !== undefined) return <AccountScreen tab={parseAccountTab(rawTab)} />;
  return <AccountIndexScreen inWorkspace ws={workspace.slug} />;
}
